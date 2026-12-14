export type BrevoRecipient = {
  email: string;
  name?: string | null;
};

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character] || character);
}

export async function sendBrevoEmail(
  recipients: BrevoRecipient[],
  subject: string,
  htmlContent: string
): Promise<void> {
  const apiKey = Deno.env.get("BREVO_API_KEY");
  const senderEmail = Deno.env.get("SENDER_EMAIL");
  const senderName = Deno.env.get("SENDER_NAME");
  if (!apiKey || !senderEmail || !senderName) {
    throw new Error("Brevo email settings are missing from the Edge Function environment.");
  }
  if (!recipients.length) throw new Error("At least one email recipient is required.");

  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": apiKey,
      "Content-Type": "application/json",
      "Accept": "application/json"
    },
    body: JSON.stringify({
      sender: { email: senderEmail, name: senderName },
      to: recipients,
      subject,
      htmlContent
    })
  });
  if (!response.ok) {
    const responseBody = await response.text();
    throw new Error(`Brevo rejected the email (${response.status}): ${responseBody}`);
  }
}
