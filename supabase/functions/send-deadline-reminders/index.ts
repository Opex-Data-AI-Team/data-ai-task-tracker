import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { escapeHtml, sendBrevoEmail, type BrevoRecipient } from "../_shared/brevo.ts";

type DueTask = {
  id: string;
  title: string | null;
  urgency: string | null;
  handler_id: string | null;
  due_at: string;
};

type Profile = {
  id: string;
  name: string | null;
  email: string | null;
};

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function taskLink(taskId: string): string {
  return `https://data-ai-task-tracker.vercel.app/task-workspace.html?id=${encodeURIComponent(taskId)}`;
}

function taskPriority(task: DueTask): string {
  const priority = String(task.urgency || "Standard");
  return ({ red: "Critical", yellow: "High", blue: "Standard" } as Record<string, string>)[priority.toLowerCase()] || priority;
}

function dueDateLabel(value: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    dateStyle: "medium",
    timeStyle: "short"
  }).format(new Date(value));
}

Deno.serve(async request => {
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Supabase service credentials are missing from the Edge Function environment.");
    return jsonResponse({ error: "The reminder service is not configured." }, 500);
  }
  if (request.headers.get("Authorization") !== `Bearer ${serviceRoleKey}`) {
    return jsonResponse({ error: "Unauthorized." }, 401);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey);
  const now = new Date().toISOString();
  try {
    const { data: dueTasks, error: taskError } = await supabase
      .from("tasks")
      .select("id, title, urgency, handler_id, due_at")
      .lte("due_at", now)
      .is("deadline_notified_at", null)
      .not("status", "ilike", "completed")
      .order("due_at", { ascending: true })
      .limit(100);
    if (taskError) throw new Error(`Unable to find due tasks: ${taskError.message}`);

    const { data: leads, error: leadError } = await supabase
      .from("profiles")
      .select("id, name, email")
      .eq("role", "team_lead");
    if (leadError) throw new Error(`Unable to load team leads: ${leadError.message}`);

    let sent = 0;
    for (const candidate of (dueTasks || []) as DueTask[]) {
      const claimedAt = new Date().toISOString();
      const { data: claimedTask, error: claimError } = await supabase
        .from("tasks")
        .update({ deadline_notified_at: claimedAt })
        .eq("id", candidate.id)
        .is("deadline_notified_at", null)
        .lte("due_at", claimedAt)
        .not("status", "ilike", "completed")
        .select("id, title, urgency, handler_id, due_at")
        .maybeSingle();
      if (claimError) throw new Error(`Unable to claim the deadline reminder: ${claimError.message}`);
      if (!claimedTask) continue;

      if (!claimedTask.handler_id) {
        throw new Error(`Due task ${claimedTask.id} has no assigned user.`);
      }
      const { data: assignee, error: assigneeError } = await supabase
        .from("profiles")
        .select("id, name, email")
        .eq("id", claimedTask.handler_id)
        .maybeSingle();
      if (assigneeError) throw new Error(`Unable to load the assigned user: ${assigneeError.message}`);
      if (!assignee?.email) throw new Error(`The assignee for due task ${claimedTask.id} has no profile email.`);
      const assigneeEmail = assignee.email;

      const recipientsByEmail = new Map<string, BrevoRecipient>();
      recipientsByEmail.set(assigneeEmail.toLowerCase(), {
        email: assigneeEmail,
        ...(assignee.name ? { name: assignee.name } : {})
      });
      for (const lead of (leads || []) as Profile[]) {
        if (lead.email) {
          recipientsByEmail.set(lead.email.toLowerCase(), {
            email: lead.email,
            ...(lead.name ? { name: lead.name } : {})
          });
        }
      }

      const title = claimedTask.title || "Untitled task";
      const priority = taskPriority(claimedTask);
      const link = taskLink(claimedTask.id);
      await sendBrevoEmail(
        Array.from(recipientsByEmail.values()),
        `Deadline reminder: ${title}`,
        `<p>The deadline for <strong>${escapeHtml(title)}</strong> has passed.</p>
         <p>Priority: <strong>${escapeHtml(priority)}</strong></p>
         <p>Due: <strong>${escapeHtml(dueDateLabel(claimedTask.due_at))} (Africa/Lagos)</strong></p>
         <p><a href="${escapeHtml(link)}">Open the task workspace</a></p>`
      );
      sent += 1;
    }

    return jsonResponse({ remindersSent: sent });
  } catch (error) {
    console.error("Deadline reminder processing failed:", error);
    return jsonResponse({
      error: error instanceof Error ? error.message : "Deadline reminder processing failed."
    }, 500);
  }
});
