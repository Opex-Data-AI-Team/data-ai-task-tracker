import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { escapeHtml, sendBrevoEmail, type BrevoRecipient } from "../_shared/brevo.ts";

type TaskRecord = {
  id: string;
  title?: string | null;
  name?: string | null;
  urgency?: string | null;
  priority?: string | null;
  status?: string | null;
  handler_id?: string | null;
};

type TaskEvent = {
  type: "INSERT" | "UPDATE";
  table: string;
  schema: string;
  record: TaskRecord;
  old_record?: TaskRecord | null;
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

function taskPriority(task: TaskRecord): string {
  const priority = String(task.urgency || task.priority || "Standard");
  return ({ red: "Critical", yellow: "High", blue: "Standard" } as Record<string, string>)[priority.toLowerCase()] || priority;
}

async function getProfile(
  supabase: ReturnType<typeof createClient>,
  userId: string
): Promise<Profile & { email: string }> {
  const { data, error } = await supabase
    .from("profiles")
    .select("id, name, email")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error(`Unable to load the task assignee: ${error.message}`);
  if (!data?.email) throw new Error("The task assignee does not have an email address in their profile.");
  return { id: data.id, name: data.name, email: data.email };
}

Deno.serve(async request => {
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Supabase service credentials are missing from the Edge Function environment.");
    return jsonResponse({ error: "The notification service is not configured." }, 500);
  }
  if (request.headers.get("Authorization") !== `Bearer ${serviceRoleKey}`) {
    return jsonResponse({ error: "Unauthorized." }, 401);
  }

  try {
    const event = await request.json() as TaskEvent;
    if (event.schema !== "public" || event.table !== "tasks" || !event.record?.id) {
      return jsonResponse({ error: "Expected a public.tasks database event." }, 400);
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey);
    const task = event.record;
    const previousTask = event.old_record || {};
    const title = task.title || task.name || "Untitled task";
    const priority = taskPriority(task);
    const link = taskLink(task.id);

    if (task.handler_id && (
      event.type === "INSERT" ||
      task.handler_id !== previousTask.handler_id
    )) {
      const assignee = await getProfile(supabase, task.handler_id);
      const recipient: BrevoRecipient = {
        email: assignee.email,
        ...(assignee.name ? { name: assignee.name } : {})
      };
      await sendBrevoEmail(
        [recipient],
        `A task has been assigned to you: ${title}`,
        `<p>Hello ${escapeHtml(assignee.name || "there")},</p>
         <p>You have been assigned <strong>${escapeHtml(title)}</strong>.</p>
         <p>Priority: <strong>${escapeHtml(priority)}</strong></p>
         <p><a href="${escapeHtml(link)}">Open the task workspace</a></p>`
      );
    }

    const completedNow = String(task.status || "").toLowerCase() === "completed" &&
      String(previousTask.status || "").toLowerCase() !== "completed";
    if (event.type === "UPDATE" && completedNow) {
      const { data: leads, error } = await supabase
        .from("profiles")
        .select("id, name, email")
        .eq("role", "team_lead");
      if (error) throw new Error(`Unable to load team leads: ${error.message}`);

      const assignee = task.handler_id
        ? await getProfile(supabase, task.handler_id)
        : null;
      const recipients: BrevoRecipient[] = [];
      for (const lead of (leads || []) as Profile[]) {
        if (lead.email) {
          recipients.push({
            email: lead.email,
            ...(lead.name ? { name: lead.name } : {})
          });
        }
      }
      if (recipients.length) {
        await sendBrevoEmail(
          recipients,
          `Task completed: ${title}`,
          `<p>${escapeHtml(assignee?.name || "The assigned user")} has completed
           <strong>${escapeHtml(title)}</strong>.</p>
           <p>Priority: <strong>${escapeHtml(priority)}</strong></p>
           <p><a href="${escapeHtml(link)}">Open the task workspace</a></p>`
        );
      }
    }

    return jsonResponse({ delivered: true });
  } catch (error) {
    console.error("Task event notification failed:", error);
    return jsonResponse({
      error: error instanceof Error ? error.message : "Task event notification failed."
    }, 500);
  }
});
