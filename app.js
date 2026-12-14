const SUPABASE_URL = "https://ckpzzmodusljhhohjpck.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_Ide0iTjC3e5Y_ecxKXk3VQ_v4_NSzzD";
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const TASK_BRIEF_BUCKET = "task-briefs";
const MAX_TASK_BRIEF_PDF_BYTES = 10 * 1024 * 1024;
const TASK_TIME_ZONE = "Africa/Lagos";
const DASHBOARD_REFRESH_INTERVAL_MS = 15_000;
const TASK_PROGRESS_REFRESH_INTERVAL_MS = 10_000;
let workspaceRefreshTimer = null;
let workspaceRefreshFocusHandler = null;

// --- Supabase Session, Profile & Data Helpers ---

async function getCurrentSessionWithProfile() {
  const { data: { session }, error } = await sb.auth.getSession();
  if (error || !session) return null;

  const { data: profile, error: profileError } = await sb
    .from("profiles")
    .select("id, name, email, role, joined_at")
    .eq("id", session.user.id)
    .single();

  if (profileError || !profile) return null;

  return {
    id: profile.id,
    name: profile.name,
    email: profile.email || session.user.email || "",
    role: profile.role || "member"
  };
}

async function fetchProfiles() {
  const { data, error } = await sb
    .from("profiles")
    .select("id, name, email, role, joined_at")
    .order("joined_at", { ascending: true });
  if (error) throw new Error("Unable to load team members.");
  return (data || []).map(row => ({
    ...row,
    joinedAt: row.joined_at
  }));
}

function renderMemberOptions(input, container, users, excludedIds, selectedIds) {
  const query = input.value.trim().toLowerCase();
  const matches = users.filter(user =>
    !excludedIds.has(user.id) &&
    !selectedIds.has(user.id) &&
    (!query || `${user.name} ${user.email || ""}`.toLowerCase().includes(query))
  ).slice(0, 30);

  if (!matches.length) {
    container.innerHTML = `<p class="picker-empty">${users.length ? "No matching members." : "No registered members are available yet."}</p>`;
    return;
  }

  container.innerHTML = matches.map(user => `
    <button class="member-option" type="button" role="option" data-user-id="${escapeHtml(user.id)}">
      <span class="member-option-initial" aria-hidden="true">${escapeHtml(user.name.charAt(0).toUpperCase())}</span>
      <span class="member-option-copy">
        <strong>${escapeHtml(user.name)}</strong>
        <small>${escapeHtml(user.email || "Workspace member")}</small>
      </span>
    </button>`).join("");
}

async function fetchTasksWithCollaborators() {
  const { data: tasks, error } = await sb
    .from("tasks")
    .select("*")
    .order("assigned_at", { ascending: false });
  if (error) throw new Error("Unable to load tasks.");

  const { data: collabs, error: collabError } = await sb
    .from("task_collaborators")
    .select("task_id, member_id, role_label, profiles(id, name, email)");
  if (collabError) throw new Error("Unable to load task collaborators.");

  const byTask = new Map();
  (collabs || []).forEach(row => {
    const list = byTask.get(row.task_id) || [];
    list.push({
      id: row.member_id,
      userId: row.member_id,
      name: row.profiles?.name || "Team member",
      email: row.profiles?.email || "",
      roleLabel: row.role_label || "Collaborator"
    });
    byTask.set(row.task_id, list);
  });

  return (tasks || []).map(t => ({
    ...t,
    handlerId: t.handler_id,
    handlerName: t.handler_name,
    creatorId: t.creator_id,
    assignedAt: t.assigned_at,
    updatedAt: t.updated_at,
    cycleVersion: t.cycle_version,
    customProgressScale: t.custom_progress_scale || [],
    activeBlocker: t.active_blocker || "",
    collaborators: byTask.get(t.id) || []
  }));
}

async function fetchActivities() {
  const { data, error } = await sb
    .from("activity_logs")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw new Error("Unable to load team activity.");
  return (data || []).map(a => ({
    id: a.id,
    userId: a.user_id,
    userName: a.user_name,
    taskId: a.task_id,
    taskTitle: a.task_title,
    message: a.message,
    type: a.type,
    timestamp: a.created_at
  }));
}

async function fetchAuditEvents() {
  const { data, error } = await sb
    .from("audit_events")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw new Error("Unable to load task audit history.");
  return (data || []).map(entry => ({
    id: entry.id,
    taskId: entry.task_id,
    taskTitle: entry.task_title,
    action: entry.action,
    summary: entry.summary,
    actorId: entry.actor_id,
    actorName: entry.actor_name,
    timestamp: entry.created_at,
    urgency: entry.urgency,
    status: entry.status,
    cycleVersion: entry.cycle_version,
    handlerId: entry.handler_id,
    affectedMemberIds: entry.affected_member_ids || [],
    taskSnapshot: entry.task_snapshot || {}
  }));
}

async function logActivity(user, message, type = "general", taskId = null, taskTitleText = null) {
  const { error } = await sb.from("activity_logs").insert({
    user_id: user.id,
    user_name: user.name,
    task_id: taskId,
    task_title: taskTitleText,
    message,
    type
  });
  if (error) throw new Error("Unable to record activity.");
}

async function insertAuditEvent(entry) {
  const { error } = await sb.from("audit_events").insert({
    task_id: entry.taskId || null,
    task_title: entry.taskTitle || null,
    action: entry.action,
    summary: entry.summary,
    actor_id: entry.actorId || null,
    actor_name: entry.actorName,
    urgency: entry.urgency || null,
    status: entry.status || null,
    cycle_version: entry.cycleVersion || 1,
    handler_id: entry.handlerId || null,
    affected_member_ids: entry.affectedMemberIds || [],
    task_snapshot: entry.taskSnapshot || {}
  });
  if (error) throw new Error("Unable to record audit event.");
}

// --- UI & Domain Helpers ---

function showMessage(element, message, isSuccess) {
  if (!element) return;
  element.textContent = message;
  element.classList.toggle("success", Boolean(isSuccess));
}

function displayNameFromEmail(email) {
  if (!email) return "Team Member";
  const localPart = email.split("@")[0].replace(/[._+-]+/g, " ").trim();
  return localPart.replace(/\b\w/g, character => character.toUpperCase()) || "Team Member";
}

function initializePasswordVisibilityToggles() {
  document.querySelectorAll("[data-password-toggle]").forEach(button => {
    const input = document.getElementById(button.getAttribute("aria-controls"));
    if (!(input instanceof HTMLInputElement)) return;

    button.addEventListener("click", () => {
      const isVisible = input.type === "password";
      input.type = isVisible ? "text" : "password";
      button.textContent = isVisible ? "Hide" : "Show";
      button.setAttribute("aria-label", `${isVisible ? "Hide" : "Show"} password`);
      button.setAttribute("aria-pressed", String(isVisible));
    });
  });
}

function formatTime(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function taskTitle(task) {
  return task.title || task.name || task.taskName || "Untitled task";
}

function normalizeUrgency(value) {
  const urgency = String(value || "blue").toLowerCase();
  return { critical: "red", high: "yellow", standard: "blue" }[urgency] || urgency;
}

function taskStatus(task) {
  return String(task.status || "in_progress").toLowerCase();
}

function isTaskCompleted(task) {
  return ["completed", "complete", "done"].includes(taskStatus(task));
}

function taskProgress(task) {
  const progress = Number(task.progress ?? task.progressPercent ?? 0);
  return Number.isFinite(progress) ? Math.min(100, Math.max(0, progress)) : 0;
}

function isAwaitingReview(task) {
  return !isTaskCompleted(task) && taskProgress(task) === 100;
}

function taskStatusLabel(task) {
  if (isTaskCompleted(task)) return "Completed";
  if (isAwaitingReview(task)) return "Awaiting lead confirmation";
  return String(task.status || "Assigned").replace(/[-_]/g, " ");
}

function taskDateTimeParts(date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TASK_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  return Object.fromEntries(parts.map(part => [part.type, part.value]));
}

function taskDateTimeFromInput(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value || "");
  if (!match) return null;

  const [, year, month, day, hour, minute] = match;
  const wallTime = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
  const offsetParts = taskDateTimeParts(new Date(wallTime));
  const representedAsUtc = Date.UTC(
    Number(offsetParts.year),
    Number(offsetParts.month) - 1,
    Number(offsetParts.day),
    Number(offsetParts.hour),
    Number(offsetParts.minute)
  );
  const date = new Date(wallTime - (representedAsUtc - wallTime));
  const displayedParts = taskDateTimeParts(date);
  if (
    displayedParts.year !== year ||
    displayedParts.month !== month ||
    displayedParts.day !== day ||
    displayedParts.hour !== hour ||
    displayedParts.minute !== minute
  ) return null;
  return date;
}

function deadlineInputValue(value) {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const parts = taskDateTimeParts(date);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function taskDateTimeLabel(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat(undefined, {
      timeZone: TASK_TIME_ZONE,
      dateStyle: "medium",
      timeStyle: "short"
    }).format(date)
    : "Date unavailable";
}

function taskDueAt(task) {
  return task.due_at || task.deadline_at;
}

function taskDeadlineLabel(task, now = Date.now()) {
  const dueAt = taskDueAt(task);
  if (isTaskCompleted(task)) {
    const completion = task.completed_at ? ` · Completed ${formatTime(task.completed_at)}` : "";
    return dueAt ? `Due ${taskDateTimeLabel(dueAt)}${completion}` : `Task completed${completion}`;
  }
  const deadline = Date.parse(dueAt);
  if (!Number.isFinite(deadline)) return "No deadline set";
  const remaining = deadline - now;
  if (remaining === 0) return `Due now · ${taskDateTimeLabel(dueAt)}`;
  let minutes = Math.floor(Math.abs(remaining) / 60000);
  const units = [[1440, "day"], [60, "hour"], [1, "minute"]];
  const parts = [];
  for (const [size, unit] of units) {
    const count = Math.floor(minutes / size);
    if (count) parts.push(`${count} ${unit}${count === 1 ? "" : "s"}`);
    minutes %= size;
  }
  const duration = parts.slice(0, 2).join(" ") || "less than a minute";
  const countdown = remaining > 0 ? `${duration} left` : `Overdue by ${duration}`;
  return `${countdown} · Due ${taskDateTimeLabel(dueAt)}`;
}

function isPrimaryTaskHandler(task, user) {
  const handlerId = task.handlerId || task.primaryHandlerId || task.userId;
  const handlerEmail = task.handlerEmail || task.primaryHandlerEmail;
  return handlerId === user.id ||
    (!handlerId && handlerEmail && handlerEmail.toLowerCase() === String(user.email || "").toLowerCase());
}

function isTaskForUser(task, user) {
  const handlerId = task.handlerId || task.primaryHandlerId || task.userId;
  const handlerEmail = task.handlerEmail || task.primaryHandlerEmail;
  const collaborators = Array.isArray(task.collaborators) ? task.collaborators : [];
  return handlerId === user.id ||
    (handlerEmail && handlerEmail.toLowerCase() === String(user.email || "").toLowerCase()) ||
    collaborators.some(collaborator => {
      if (!collaborator) return false;
      const collaboratorId = typeof collaborator === "string" ? collaborator : collaborator.id || collaborator.userId;
      const collaboratorEmail = typeof collaborator === "object" && collaborator ? collaborator.email : "";
      return collaboratorId === user.id ||
        (collaboratorEmail && collaboratorEmail.toLowerCase() === String(user.email || "").toLowerCase());
    });
}

function getTaskParticipantIds(task) {
  const ids = [];
  const handlerId = task.handlerId || task.primaryHandlerId || task.userId;
  if (handlerId) ids.push(handlerId);
  const collaborators = Array.isArray(task.collaborators) ? task.collaborators : [];
  collaborators.forEach(collaborator => {
    if (!collaborator) return;
    const id = typeof collaborator === "string" ? collaborator : collaborator.id || collaborator.userId;
    if (id) ids.push(id);
  });
  return Array.from(new Set(ids));
}

function getActiveTaskBlockers(task) {
  const blockerSources = [task.activeBlocker, task.blocker, task.blockers];
  return blockerSources.flatMap(source => {
    if (Array.isArray(source)) {
      return source.filter(item => item && (typeof item === "string" || item.active !== false))
        .map(item => typeof item === "string" ? item : item.message || item.text || "");
    }
    return typeof source === "string" && source ? [source] : [];
  }).map(text => text.trim()).filter(Boolean);
}

function getTaskBlocker(task) {
  return getActiveTaskBlockers(task).join(", ");
}

function getTaskCollaborator(task, user) {
  const collaborators = Array.isArray(task.collaborators) ? task.collaborators : [];
  return collaborators.find(collaborator => {
    if (!collaborator) return false;
    return typeof collaborator === "string"
      ? collaborator === user.id
      : collaborator.id === user.id || collaborator.userId === user.id ||
        (collaborator.email && collaborator.email.toLowerCase() === String(user.email || "").toLowerCase());
  });
}

function buildTaskAuditPayload(task, actor, action, summary, previousTask) {
  const priorParticipants = previousTask ? getTaskParticipantIds(previousTask) : [];
  const currentParticipants = getTaskParticipantIds(task);
  const collaborators = Array.isArray(task.collaborators) ? task.collaborators : [];
  return {
    taskId: task.id,
    taskTitle: taskTitle(task),
    action,
    summary,
    actorId: actor.id,
    actorName: actor.name,
    timestamp: new Date().toISOString(),
    urgency: task.urgency || task.priority || "blue",
    status: task.status || "in_progress",
    assignedAt: task.assignedAt || task.createdAt || "",
    cycleVersion: Math.max(1, Number(task.cycleVersion) || 1),
    handlerId: task.handlerId || task.primaryHandlerId || task.userId || null,
    handlerName: task.handlerName || task.primaryHandlerName || "",
    affectedMemberIds: Array.from(new Set([...priorParticipants, ...currentParticipants])),
    taskSnapshot: {
      title: taskTitle(task),
      urgency: task.urgency || task.priority || "blue",
      status: task.status || "in_progress",
      assignedAt: task.assignedAt || task.createdAt || "",
      cycleVersion: Math.max(1, Number(task.cycleVersion) || 1),
      handlerId: task.handlerId || task.primaryHandlerId || task.userId || "",
      handlerName: task.handlerName || task.primaryHandlerName || "",
      collaborators: collaborators.map(collaborator =>
        typeof collaborator === "string" ? collaborator : collaborator ? {
          id: collaborator.id || collaborator.userId || "",
          name: collaborator.name || "Team member",
          roleLabel: collaborator.roleLabel || "Collaborator"
        } : "")
    }
  };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function sanitizeRichText(html) {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const allowedTags = new Set(["P", "BR", "STRONG", "B", "EM", "I", "U", "UL", "OL", "LI", "H2", "H3", "BLOCKQUOTE", "A"]);
  const discardedTags = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "SVG", "MATH", "FORM"]);
  const container = document.createElement("div");

  function copySafeNodes(source, target) {
    for (const node of source.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        target.appendChild(document.createTextNode(node.textContent));
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;

      const tagName = node.tagName.toUpperCase();
      if (discardedTags.has(tagName)) continue;
      if (!allowedTags.has(tagName)) {
        copySafeNodes(node, target);
        continue;
      }

      const cleanElement = document.createElement(tagName.toLowerCase());
      if (tagName === "A") {
        const href = node.getAttribute("href");
        if (href) {
          try {
            const url = new URL(href, window.location.href);
            if (["http:", "https:", "mailto:"].includes(url.protocol)) cleanElement.setAttribute("href", url.href);
          } catch {
            // Invalid links are kept as plain text.
          }
        }
      }
      target.appendChild(cleanElement);
      copySafeNodes(node, cleanElement);
    }
  }

  copySafeNodes(parsed.body, container);
  return container.innerHTML;
}

function normalizeGoogleDocsUrl(value) {
  const rawUrl = String(value || "").trim();
  if (!rawUrl) return null;

  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Enter a valid Google Docs link.");
  }
  if (url.protocol !== "https:" || url.hostname !== "docs.google.com" || !url.pathname.startsWith("/document/")) {
    throw new Error("Use an HTTPS link to a Google Docs document.");
  }
  return url.href;
}

async function validateTaskBriefPdf(file) {
  if (file.size > MAX_TASK_BRIEF_PDF_BYTES) {
    throw new Error("Choose a PDF smaller than 10 MB.");
  }
  if (!file.name.toLowerCase().endsWith(".pdf")) {
    throw new Error("The task attachment must be a PDF.");
  }
  const signature = await file.slice(0, 5).text();
  if (signature !== "%PDF-") {
    throw new Error("The selected file is not a valid PDF.");
  }
}

async function renderTaskBrief(task) {
  const content = document.querySelector("#task-brief-content");
  const attachments = document.querySelector("#task-brief-attachments");
  if (content) {
    content.innerHTML = task.brief_html
      ? sanitizeRichText(task.brief_html)
      : '<p class="empty-state">No written brief was provided.</p>';
  }
  if (!attachments) return;

  const links = [];
  const errors = [];
  if (task.brief_google_doc_url) {
    try {
      const docUrl = normalizeGoogleDocsUrl(task.brief_google_doc_url);
      links.push(`<a href="${escapeHtml(docUrl)}" target="_blank" rel="noopener noreferrer">Open Google Doc</a>`);
    } catch (error) {
      errors.push(error.message);
    }
  }
  if (task.brief_pdf_path) {
    const { data, error } = await sb.storage
      .from(TASK_BRIEF_BUCKET)
      .createSignedUrl(task.brief_pdf_path, 60 * 60);
    if (error) errors.push(`The attached PDF could not be opened: ${error.message}`);
    else links.push(`<a href="${escapeHtml(data.signedUrl)}" target="_blank" rel="noopener noreferrer">Open attached PDF</a>`);
  }

  if (errors.length) {
    links.push(`<p class="form-message">${escapeHtml(errors.join(" "))}</p>`);
  }
  attachments.innerHTML = links.join("");
  attachments.hidden = links.length === 0;
}

function renderTaskCard(task, users, isLead, session) {
  const handlerId = task.handlerId || task.primaryHandlerId || task.userId;
  const handler = users.find(user => user.id === handlerId);
  const handlerName = task.handlerName || task.primaryHandlerName || (handler && handler.name) || "Unassigned";
  const progress = taskProgress(task);
  const blockers = getActiveTaskBlockers(task);
  const blockerCount = blockers.length;
  const status = taskStatusLabel(task);
  const urgency = normalizeUrgency(task.urgency || task.priority || "Standard");
  const urgencyLabel = { red: "Critical", yellow: "High", blue: "Standard" }[urgency] || urgency;
  const collaborators = Array.isArray(task.collaborators) ? task.collaborators : [];
  const customScale = Array.isArray(task.customProgressScale) ? task.customProgressScale : [];
  const collaboratorNames = collaborators.map(collaborator => {
    if (!collaborator) return "";
    if (typeof collaborator === "string") return collaborator;
    return `${collaborator.name || "Team member"}${collaborator.roleLabel ? ` (${collaborator.roleLabel})` : ""}`;
  }).filter(Boolean);
  const cycleVersion = Math.max(1, Number(task.cycleVersion) || 1);
  const collaborator = session && getTaskCollaborator(task, session);
  const canOpenWorkspace = session && (isLead || isTaskForUser(task, session));
  const workspaceRole = session && !isLead
    ? isPrimaryTaskHandler(task, session) ? "Primary handler" : collaborator && typeof collaborator === "object" ? `Collaborator · ${collaborator.roleLabel || "Team member"}` : "Collaborator"
    : "";

  return `
    <article class="task-item">
      <div class="task-item-top">
        <div>
          <span class="urgency-dot urgency-${escapeHtml(urgency)}"></span>
          <span class="task-owner">${escapeHtml(handlerName)}</span>
        </div>
        <div class="task-badges">
          <span class="urgency-chip urgency-${escapeHtml(urgency)}">${escapeHtml(urgencyLabel)}</span>
          <span class="task-state">${escapeHtml(status)}</span>
          <span class="cycle-badge">v${cycleVersion}</span>
        </div>
      </div>
      ${workspaceRole ? `<p class="task-role-label">${escapeHtml(workspaceRole)}</p>` : ""}
      <h3>${escapeHtml(taskTitle(task))}</h3>
      <div class="progress-label"><span>Progress</span><strong>${progress}%</strong></div>
      <div class="progress-track" role="progressbar" aria-valuenow="${progress}" aria-valuemin="0" aria-valuemax="100" aria-label="${progress}% complete">
        <span style="width:${progress}%"></span>
      </div>
      ${customScale.length ? `<div class="custom-scale" aria-label="Custom progress milestones">${customScale.map((milestone, index) => {
        const label = typeof milestone === "string" ? milestone : milestone.label;
        const percent = typeof milestone === "string" ? "" : `${milestone.percent}%`;
        return `<span class="custom-scale-label">${escapeHtml(label || `Milestone ${index + 1}`)}${percent ? ` · ${escapeHtml(percent)}` : ""}</span>`;
      }).join("")}</div>` : ""}
      ${collaboratorNames.length ? `<p class="task-collaborators"><strong>Collaborators:</strong> ${escapeHtml(collaboratorNames.join(", "))}</p>` : ""}
      ${task.assignedAt ? `<p class="task-assigned">Assigned ${escapeHtml(formatTime(task.assignedAt))}</p>` : ""}
      ${taskDueAt(task) ? `<p class="task-deadline">Deadline ${escapeHtml(taskDateTimeLabel(taskDueAt(task)))}</p>` : ""}
      ${blockerCount ? `<p class="blocker-note"><strong>${blockerCount} active ${blockerCount === 1 ? "blocker" : "blockers"}</strong> ${escapeHtml(blockers.join(", "))}</p>` : ""}
      ${isLead && task.updatedAt ? `<p class="task-updated">Updated ${escapeHtml(formatTime(task.updatedAt))}</p>` : ""}
      ${canOpenWorkspace ? `<a class="task-workspace-link" href="task-workspace.html?id=${encodeURIComponent(task.id)}">Open task workspace <span aria-hidden="true">→</span></a>` : ""}
    </article>`;
}

function renderUpdates(container, activities, limit) {
  if (!container) return;
  if (!activities.length) {
    container.innerHTML = '<p class="empty-state">No updates have been recorded yet. Sign-ins and future task changes will appear here.</p>';
    return;
  }
  const visible = activities.slice().sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)).slice(0, limit);
  container.innerHTML = visible.map(item => `
    <article class="update-item">
      <span class="update-marker" aria-hidden="true"></span>
      <div class="update-copy">
        <p><strong>${escapeHtml(item.userName || "Team member")}</strong> ${escapeHtml(item.message || "updated team activity")}</p>
        <time datetime="${escapeHtml(item.timestamp || "")}">${escapeHtml(formatTime(item.timestamp))}</time>
      </div>
    </article>`).join("");
}

// --- Auth & Page Initialization ---

function initializeLogin() {
  const form = document.querySelector("#login-form");
  if (!form) return;

  const message = document.querySelector("#login-message");
  const forgotPasswordLink = document.querySelector("#forgot-password");
  if (forgotPasswordLink) {
    forgotPasswordLink.addEventListener("click", async event => {
      event.preventDefault();
      const emailInput = form.elements.email;
      const email = window.prompt("Enter your account email address:", emailInput.value.trim());
      if (email === null) return;
      const normalizedEmail = email.trim().toLowerCase();
      const emailValidator = document.createElement("input");
      emailValidator.type = "email";
      emailValidator.value = normalizedEmail;
      if (!emailValidator.checkValidity()) {
        showMessage(message, "Enter a valid email address to request a password reset.", false);
        emailInput.focus();
        return;
      }

      try {
        const { error } = await sb.auth.resetPasswordForEmail(normalizedEmail, {
          redirectTo: "https://data-ai-task-tracker.vercel.app/reset-password.html"
        });
        if (error) throw error;
        showMessage(message, "If an account exists for that email, a password recovery link has been sent.", true);
      } catch (error) {
        showMessage(message, error.message || "A password recovery email could not be sent.", false);
      }
    });
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    message.classList.remove("success");
    message.textContent = "";
    if (!form.reportValidity()) return;

    const email = form.elements.email.value.trim().toLowerCase();
    const password = form.elements.password.value;

    try {
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) {
        showMessage(message, error.message || "Sign in could not be completed.", false);
        return;
      }

      const profile = await getCurrentSessionWithProfile();
      await logActivity(
        profile || { id: data.user.id, name: displayNameFromEmail(email) },
        "signed in to the workspace",
        "login"
      );
      window.location.assign("dashboard.html");
    } catch (error) {
      showMessage(message, error.message || "Sign in could not be completed. Please try again.", false);
    }
  });
}

function initializePasswordReset() {
  const form = document.querySelector("#reset-password-form");
  if (!form) return;

  const message = document.querySelector("#reset-password-message");
  const submitButton = form.querySelector("button[type='submit']");
  sb.auth.getSession().then(({ data, error }) => {
    if (error) showMessage(message, error.message || "The recovery link could not be verified.", false);
    else if (!data.session) showMessage(message, "Open a valid password recovery link from your email to continue.", false);
  }).catch(error => {
    showMessage(message, error.message || "The recovery link could not be verified.", false);
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    showMessage(message, "", false);
    if (!form.reportValidity()) return;

    const password = form.elements.password.value;
    if (password !== form.elements.confirmPassword.value) {
      showMessage(message, "The passwords do not match.", false);
      form.elements.confirmPassword.focus();
      return;
    }

    if (submitButton) submitButton.disabled = true;
    try {
      const { error } = await sb.auth.updateUser({ password });
      if (error) throw error;
      showMessage(message, "Your password has been updated. You can now sign in with your new password.", true);
      form.hidden = true;
    } catch (error) {
      showMessage(message, error.message || "Your password could not be updated.", false);
    } finally {
      if (submitButton) submitButton.disabled = false;
    }
  });
}

function initializeSignup() {
  const form = document.querySelector("#signup-form");
  if (!form) return;

  const message = document.querySelector("#signup-message");
  form.addEventListener("submit", async event => {
    event.preventDefault();
    message.classList.remove("success");
    message.textContent = "";
    if (!form.reportValidity()) return;

    const name = form.elements.name.value.trim();
    const email = form.elements.email.value.trim().toLowerCase();
    const password = form.elements.password.value;

    if (!name) {
      showMessage(message, "Enter your full name to continue.", false);
      form.elements.name.focus();
      return;
    }

    try {
      const { data, error } = await sb.auth.signUp({
        email,
        password,
        options: {
          data: { name }
        }
      });

      if (error) {
        showMessage(message, error.message || "Your account could not be created.", false);
        return;
      }

      if (!data.session) {
        showMessage(
          message,
          "Account created. Check your email inbox to confirm your address, then sign in.",
          true
        );
        return;
      }

      await logActivity(
        { id: data.user.id, name },
        "created an account and joined the workspace",
        "join"
      );
      window.location.assign("dashboard.html");
    } catch (error) {
      showMessage(message, error.message || "Your account could not be created. Please try again.", false);
    }
  });
}

async function initializeDashboard() {
  const page = document.body.dataset.page;
  if (!["dashboard", "profile", "task-workspace", "team-members", "member-profile"].includes(page)) return;

  let session;
  try {
    session = await getCurrentSessionWithProfile();
  } catch (error) {
    const target = document.querySelector("#dashboard-error, #profile-error, #task-workspace-error, #directory-error, #inspector-error");
    showMessage(target, error.message || "Unable to verify your session.", false);
    return;
  }

  if (!session) {
    window.location.replace("index.html");
    return;
  }

  document.querySelectorAll("#account-name").forEach(element => {
    element.textContent = session.name;
  });
  document.querySelectorAll("#user-avatar").forEach(element => {
    element.textContent = session.name.charAt(0).toUpperCase();
  });
  document.querySelectorAll(".lead-only-nav").forEach(element => {
    element.hidden = session.role !== "team_lead";
  });

  document.querySelectorAll("#sign-out").forEach(button => {
    button.addEventListener("click", async () => {
      await sb.auth.signOut();
      window.location.assign("index.html");
    });
  });

  if (page === "profile") {
    try {
      await renderProfile(session);
    } catch (error) {
      showMessage(document.querySelector("#profile-error"), error.message || "Your profile could not be loaded.", false);
    }
    return;
  }

  if (page === "task-workspace") {
    try {
      await initializeTaskWorkspace(session);
    } catch (error) {
      showMessage(document.querySelector("#task-workspace-error"), error.message || "The task workspace could not be loaded.", false);
    }
    return;
  }

  if (page === "team-members" || page === "member-profile") {
    if (session.role !== "team_lead") {
      window.location.replace("dashboard.html");
      return;
    }
    try {
      if (page === "team-members") await renderMemberDirectory();
      else await renderMemberInspector(session);
    } catch (error) {
      const target = page === "team-members" ? "#directory-error" : "#inspector-error";
      showMessage(document.querySelector(target), error.message || "The team member information could not be loaded.", false);
    }
    return;
  }

  try {
    initializeLeadLogin();
    if (session.role === "team_lead") initializeTaskCreation(session);
    await renderDashboard(session);
    if (new URLSearchParams(window.location.search).get("notice") === "task-delete-history-warning") {
      showMessage(
        document.querySelector("#dashboard-error"),
        "The task was deleted, but some history could not be recorded.",
        false
      );
    }
    startDashboardAutoRefresh(session);
  } catch (error) {
    showMessage(document.querySelector("#dashboard-error"), error.message || "The dashboard could not be loaded.", false);
  }
}

// --- Team Lead Secret Code Elevation ---

function initializeLeadLogin() {
  const openButton = document.querySelector("#team-lead-open");
  const modal = document.querySelector("#team-lead-modal");
  const form = document.querySelector("#team-lead-form");
  const message = document.querySelector("#team-lead-message");

  if (!openButton || !form || !(modal instanceof HTMLDialogElement)) return;

  openButton.addEventListener("click", () => {
    showMessage(message, "", false);
    form.reset();
    if (!modal.open) modal.showModal();
    const codeInput = form.elements.code || form.querySelector("input[type='password'], input[type='text']");
    if (codeInput) codeInput.focus();
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    showMessage(message, "", false);
    if (!form.reportValidity()) return;
    const codeInput = form.elements.code || form.querySelector("input[type='password'], input[type='text']");
    const secretCode = codeInput ? codeInput.value.trim() : "";

    try {
      const { error } = await sb.rpc("promote_to_team_lead", { secret_code: secretCode });
      if (error) {
        showMessage(message, error.message || "Invalid team leader code.", false);
        return;
      }

      showMessage(message, "Team Lead access enabled. Refreshing dashboard...", true);
      window.location.reload();
    } catch (error) {
      showMessage(message, error.message || "Could not verify Team Lead code.", false);
    }
  });
}

// --- Task Creation (Team Lead) ---

function initializeTaskCreation(session) {
  const dialog = document.querySelector("#create-task-dialog");
  const openButton = document.querySelector("#create-task-open");
  const form = document.querySelector("#create-task-form");
  const editor = document.querySelector("#task-brief-editor");
  if (!dialog || !openButton || !form || session.role !== "team_lead") return;

  const message = document.querySelector("#create-task-message");
  const dashboardMessage = document.querySelector("#dashboard-error");
  const primarySearch = document.querySelector("#primary-handler-search");
  const primaryResults = document.querySelector("#primary-handler-results");
  const primarySelected = document.querySelector("#primary-handler-selected");
  const collaboratorSearch = document.querySelector("#collaborator-search");
  const collaboratorResults = document.querySelector("#collaborator-results");
  const selectedCollaboratorsView = document.querySelector("#selected-collaborators");
  const cancelButton = document.querySelector("#cancel-create-task");
  const collaboratorRoles = new Map();
  let teamMembers = [];
  let primaryHandler = null;

  openButton.hidden = false;

  function renderPrimarySelection() {
    if (!primaryHandler) {
      primarySelected.innerHTML = '<span class="selection-placeholder">Choose one member as the primary handler.</span>';
      return;
    }
    primarySelected.innerHTML = `<div class="selected-person-chip">
      <span class="member-option-initial" aria-hidden="true">${escapeHtml(primaryHandler.name.charAt(0).toUpperCase())}</span>
      <span><strong>${escapeHtml(primaryHandler.name)}</strong><small>Primary task handler</small></span>
      <button class="remove-collaborator" type="button" id="clear-primary-handler" aria-label="Remove primary handler">×</button>
    </div>`;
  }

  function renderCollaborators() {
    selectedCollaboratorsView.innerHTML = Array.from(collaboratorRoles.entries()).map(([id, collaborator]) => `
      <div class="collaborator-chip">
        <span class="member-option-initial" aria-hidden="true">${escapeHtml(collaborator.user.name.charAt(0).toUpperCase())}</span>
        <span class="collaborator-name">${escapeHtml(collaborator.user.name)}</span>
        <label class="visually-hidden" for="collaborator-role-${escapeHtml(id)}">Role for ${escapeHtml(collaborator.user.name)}</label>
        <input class="collaborator-role" id="collaborator-role-${escapeHtml(id)}" data-collaborator-role="${escapeHtml(id)}" maxlength="40" value="${escapeHtml(collaborator.roleLabel)}" placeholder="Role label">
        <button class="remove-collaborator" type="button" data-remove-collaborator="${escapeHtml(id)}" aria-label="Remove ${escapeHtml(collaborator.user.name)} as collaborator">×</button>
      </div>`).join("");
  }

  function refreshPrimaryOptions() {
    const excluded = new Set(collaboratorRoles.keys());
    if (primaryHandler) excluded.delete(primaryHandler.id);
    renderMemberOptions(primarySearch, primaryResults, teamMembers, excluded, new Set());
  }

  function refreshCollaboratorOptions() {
    const excluded = new Set(primaryHandler ? [primaryHandler.id] : []);
    renderMemberOptions(collaboratorSearch, collaboratorResults, teamMembers, excluded, new Set(collaboratorRoles.keys()));
  }

  openButton.addEventListener("click", async () => {
    form.reset();
    editor.replaceChildren();
    primaryHandler = null;
    collaboratorRoles.clear();
    primarySearch.value = "";
    collaboratorSearch.value = "";
    primaryResults.replaceChildren();
    collaboratorResults.replaceChildren();
    selectedCollaboratorsView.replaceChildren();
    showMessage(message, "", false);
    showMessage(dashboardMessage, "", false);
    renderPrimarySelection();
    renderCollaborators();
    dialog.showModal();
    document.querySelector("#task-name").focus();

    try {
      teamMembers = await fetchProfiles();
    } catch (error) {
      showMessage(message, error.message || "Team members could not be loaded.", false);
    }
  });

  if (cancelButton) cancelButton.addEventListener("click", () => dialog.close());

  primarySearch.addEventListener("focus", refreshPrimaryOptions);
  primarySearch.addEventListener("input", refreshPrimaryOptions);
  primaryResults.addEventListener("click", event => {
    const option = event.target.closest("button[data-user-id]");
    if (!option) return;
    primaryHandler = teamMembers.find(user => user.id === option.dataset.userId) || null;
    if (primaryHandler) collaboratorRoles.delete(primaryHandler.id);
    primarySearch.value = "";
    primaryResults.replaceChildren();
    renderPrimarySelection();
    renderCollaborators();
    refreshCollaboratorOptions();
  });

  primarySelected.addEventListener("click", event => {
    if (!event.target.closest("#clear-primary-handler")) return;
    primaryHandler = null;
    renderPrimarySelection();
    refreshCollaboratorOptions();
  });

  collaboratorSearch.addEventListener("focus", refreshCollaboratorOptions);
  collaboratorSearch.addEventListener("input", refreshCollaboratorOptions);
  collaboratorResults.addEventListener("click", event => {
    const option = event.target.closest("button[data-user-id]");
    if (!option) return;
    const user = teamMembers.find(member => member.id === option.dataset.userId);
    if (!user || collaboratorRoles.has(user.id) || (primaryHandler && primaryHandler.id === user.id)) return;
    collaboratorRoles.set(user.id, { user, roleLabel: "Collaborator" });
    collaboratorSearch.value = "";
    renderCollaborators();
    refreshCollaboratorOptions();
  });

  selectedCollaboratorsView.addEventListener("input", event => {
    const id = event.target.dataset.collaboratorRole;
    if (!id || !collaboratorRoles.has(id)) return;
    collaboratorRoles.get(id).roleLabel = event.target.value.trim() || "Collaborator";
  });

  selectedCollaboratorsView.addEventListener("click", event => {
    const removeButton = event.target.closest("button[data-remove-collaborator]");
    if (!removeButton) return;
    collaboratorRoles.delete(removeButton.dataset.removeCollaborator);
    renderCollaborators();
    refreshCollaboratorOptions();
  });

  document.querySelectorAll("[data-editor-command]").forEach(button => {
    button.addEventListener("mousedown", event => event.preventDefault());
    button.addEventListener("click", () => {
      editor.focus();
      document.execCommand(button.dataset.editorCommand, false, button.dataset.editorValue || null);
    });
  });

  editor.addEventListener("paste", event => {
    event.preventDefault();
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    const html = clipboard.getData("text/html");
    const content = html
      ? sanitizeRichText(html)
      : escapeHtml(clipboard.getData("text/plain")).replace(/\r?\n/g, "<br>");
    document.execCommand("insertHTML", false, content);
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    showMessage(message, "", false);
    if (!form.reportValidity()) return;

    const title = (form.elements.title?.value || "").trim();
    const urgency = (form.elements.urgency?.value || "standard").toLowerCase();
    const deadline = taskDateTimeFromInput(form.elements.deadline.value);
    if (!deadline) {
      showMessage(message, "Enter a valid deadline in Africa/Lagos time.", false);
      return;
    }
    if (!title) {
      showMessage(message, "Enter a task name before creating the task.", false);
      return;
    }
    if (!primaryHandler) {
      showMessage(message, "Choose one registered member as the primary task handler.", false);
      primarySearch.focus();
      refreshPrimaryOptions();
      return;
    }

    const labels = document.querySelector("#custom-progress-scale").value
      .split(/[,\n]+/)
      .map(label => label.trim())
      .filter(Boolean);
    if (labels.length > 12 || labels.some(label => label.length > 40)) {
      showMessage(message, "Use up to 12 milestone labels, with no more than 40 characters each.", false);
      return;
    }

    const pdfInput = document.querySelector("#task-brief-pdf");
    const googleDocInput = document.querySelector("#task-google-doc-url");
    const briefPdf = pdfInput.files && pdfInput.files[0];
    let googleDocUrl;
    try {
      googleDocUrl = normalizeGoogleDocsUrl(googleDocInput.value);
      if (briefPdf) await validateTaskBriefPdf(briefPdf);
    } catch (error) {
      showMessage(message, error.message || "Check the task brief attachment.", false);
      return;
    }

    const now = new Date().toISOString();
    const customProgressScale = labels.map((label, index) => ({
      label,
      percent: labels.length === 1 ? 100 : Math.round((index / (labels.length - 1)) * 100)
    }));
    const collaborators = Array.from(collaboratorRoles.values()).map(({ user, roleLabel }) => ({
      id: user.id,
      name: user.name,
      email: user.email || "",
      roleLabel: roleLabel.trim() || "Collaborator"
    }));

    const submitButton = form.querySelector("button[type='submit']");
    if (submitButton) submitButton.disabled = true;
    let uploadedBriefPdfPath = null;
    let taskCreated = false;
    try {
      if (briefPdf) {
        const uploadPath = `${session.id}/${crypto.randomUUID()}.pdf`;
        const { error: uploadError } = await sb.storage
          .from(TASK_BRIEF_BUCKET)
          .upload(uploadPath, briefPdf, { contentType: "application/pdf", upsert: false });
        if (uploadError) throw new Error(`The PDF could not be uploaded: ${uploadError.message}`);
        uploadedBriefPdfPath = uploadPath;
      }

      const { data: createdTask, error } = await sb
        .from("tasks")
        .insert({
          title,
          status: "Assigned",
          urgency,
          progress: 0,
          custom_progress_scale: customProgressScale,
          brief_html: sanitizeRichText(editor.innerHTML),
          brief_pdf_path: uploadedBriefPdfPath,
          brief_google_doc_url: googleDocUrl,
          handler_id: primaryHandler.id,
          handler_name: primaryHandler.name,
          creator_id: session.id,
          cycle_version: 1,
          cycle_history: [],
          active_blocker: null,
          deadline_at: deadline.toISOString(),
          due_at: deadline.toISOString(),
          assigned_at: now,
          updated_at: now
        })
        .select("*")
        .single();

      if (error) throw new Error(error.message || "Unable to create task.");
      taskCreated = true;

      const auditEntry = buildTaskAuditPayload(
        {
          ...createdTask,
          handlerId: createdTask.handler_id,
          handlerName: createdTask.handler_name,
          assignedAt: createdTask.assigned_at,
          cycleVersion: createdTask.cycle_version,
          collaborators
        },
        session,
        "created",
        `Created "${title}" for ${primaryHandler.name}`,
        null
      );

      const followUpWrites = [
        insertAuditEvent(auditEntry),
        logActivity(session, `created task "${title}" for ${primaryHandler.name}`, "task-created", createdTask.id, title)
      ];
      if (collaborators.length) {
        followUpWrites.push(
          sb.from("task_collaborators").insert(collaborators.map(collaborator => ({
            task_id: createdTask.id,
            member_id: collaborator.id,
            role_label: collaborator.roleLabel
          }))).then(({ error: collaboratorError }) => {
            if (collaboratorError) throw new Error(collaboratorError.message || "Unable to save collaborators.");
          })
        );
      }

      const followUpResults = await Promise.allSettled(followUpWrites);
      const followUpErrors = followUpResults
        .filter(result => result.status === "rejected")
        .map(result => result.reason.message || "A task history record could not be saved.");

      form.reset();
      editor.replaceChildren();
      if (submitButton) submitButton.disabled = false;
      dialog.close();
      try {
        await renderDashboard(session);
      } catch (error) {
        showMessage(dashboardMessage, `Task was created, but the dashboard could not refresh: ${error.message}`, false);
        return;
      }
      showMessage(
        dashboardMessage,
        followUpErrors.length
          ? `Task created, but some related records could not be saved: ${followUpErrors.join(" ")}`
          : `Task "${title}" created.`,
        followUpErrors.length === 0
      );
    } catch (error) {
      let errorMessage = error.message || "Could not create the task.";
      if (uploadedBriefPdfPath && !taskCreated) {
        try {
          const { error: cleanupError } = await sb.storage.from(TASK_BRIEF_BUCKET).remove([uploadedBriefPdfPath]);
          if (cleanupError) errorMessage += ` The uploaded PDF could not be cleaned up: ${cleanupError.message}`;
        } catch (cleanupError) {
          errorMessage += ` The uploaded PDF could not be cleaned up: ${cleanupError.message}`;
        }
      }
      showMessage(message, errorMessage, false);
    } finally {
      if (submitButton) submitButton.disabled = false;
    }
  });
}

// --- Dashboard, Profile, Directory & Inspector Rendering ---

async function renderDashboard(session) {
  const isLead = session.role === "team_lead";
  const leadMetrics = document.querySelector("#lead-metrics");
  const leadButton = document.querySelector("#team-lead-open");
  const createTaskButton = document.querySelector("#create-task-open");
  if (leadMetrics) leadMetrics.hidden = !isLead;
  if (leadButton) leadButton.hidden = isLead;
  if (createTaskButton) createTaskButton.hidden = !isLead;

  const [users, tasks, activities] = await Promise.all([
    fetchProfiles(),
    fetchTasksWithCollaborators(),
    fetchActivities()
  ]);

  const activeTasks = tasks.filter(task => !isTaskCompleted(task));
  const completedTasks = tasks.filter(isTaskCompleted);

  const titleEl = document.querySelector("#dashboard-title");
  const subtitleEl = document.querySelector("#dashboard-subtitle");
  if (titleEl) titleEl.textContent = isLead ? "Team Lead Dashboard" : `Good to see you, ${session.name}`;
  if (subtitleEl) {
    subtitleEl.textContent = isLead
      ? "See what everyone is working on and review the team’s activity history."
      : "Here’s what your team is working on.";
  }

  if (isLead) {
    const activeCount = document.querySelector("#active-count");
    const completedCount = document.querySelector("#completed-count");
    const memberCount = document.querySelector("#member-count");
    const updatesTitle = document.querySelector("#updates-title");
    const updatesEyebrow = document.querySelector("#updates-eyebrow");
    const peopleDesc = document.querySelector("#people-description");
    if (activeCount) activeCount.textContent = activeTasks.length;
    if (completedCount) completedCount.textContent = completedTasks.length;
    if (memberCount) memberCount.textContent = users.length;
    if (updatesTitle) updatesTitle.textContent = "Team history";
    if (updatesEyebrow) updatesEyebrow.textContent = "All recorded actions";
    if (peopleDesc) peopleDesc.textContent = "Everyone registered in this workspace.";
  }

  const taskFeed = document.querySelector("#task-feed");
  if (taskFeed) {
    const visibleTasks = isLead ? tasks : activeTasks;
    taskFeed.innerHTML = visibleTasks.length
      ? visibleTasks.map(task => renderTaskCard(task, users, isLead, session)).join("")
      : `<p class="empty-state">${isLead
        ? "No tasks have been created yet. Once tasks and updates are recorded, this dashboard will show what the team has done and what is in progress."
        : "No tasks are in progress yet. When tasks are assigned, everyone will be able to see the current work, progress, and blockers here."}</p>`;
  }

  const peopleCount = document.querySelector("#people-count");
  const peopleList = document.querySelector("#people-list");
  if (peopleCount) peopleCount.textContent = users.length;
  if (peopleList) {
    if (!users.length) {
      peopleList.innerHTML = '<p class="empty-state">No team members yet.</p>';
    } else {
      peopleList.innerHTML = users.map(user => {
        const personalTasks = tasks.filter(task => isTaskForUser(task, user));
        const inProgressCount = personalTasks.filter(task => !isTaskCompleted(task)).length;
        return `<article class="person-row">
          <span class="person-avatar">${escapeHtml(user.name.charAt(0).toUpperCase())}</span>
          <span class="person-info"><strong>${escapeHtml(user.name)}</strong><small>${inProgressCount ? `${inProgressCount} active ${inProgressCount === 1 ? "task" : "tasks"}` : "Nothing active yet"}</small></span>
          ${user.id === session.id ? '<span class="you-label">You</span>' : ""}
        </article>`;
      }).join("");
    }
  }

  const updatesCount = document.querySelector("#updates-count");
  if (updatesCount) updatesCount.textContent = activities.length;
  renderUpdates(document.querySelector("#updates-list"), activities, isLead ? activities.length : 8);

  const memberWorkspace = document.querySelector("#member-workspace-section");
  if (memberWorkspace) {
    memberWorkspace.hidden = isLead;
    if (!isLead) {
      const myTasks = tasks.filter(task => isTaskForUser(task, session));
      const myCount = document.querySelector("#my-workspace-count");
      const myList = document.querySelector("#my-workspace-list");
      if (myCount) myCount.textContent = myTasks.length;
      if (myList) {
        myList.innerHTML = myTasks.length
          ? myTasks.map(task => renderTaskCard(task, users, false, session)).join("")
          : '<p class="empty-state">You have no assigned or collaborator tasks yet.</p>';
      }
    }
  }
}

function startDashboardAutoRefresh(session) {
  let refreshInProgress = false;
  const refresh = async () => {
    if (document.hidden || document.querySelector("dialog[open]") || refreshInProgress) return;
    refreshInProgress = true;
    try {
      await renderDashboard(session);
      showMessage(document.querySelector("#dashboard-error"), "", false);
    } catch (error) {
      showMessage(document.querySelector("#dashboard-error"), error.message || "The dashboard could not refresh.", false);
    } finally {
      refreshInProgress = false;
    }
  };

  window.addEventListener("focus", refresh);
  window.setInterval(refresh, DASHBOARD_REFRESH_INTERVAL_MS);
}

async function renderProfile(session) {
  const [users, allTasks, allActivities, points] = await Promise.all([
    fetchProfiles(),
    fetchTasksWithCollaborators(),
    fetchActivities(),
    sb.rpc("get_my_completion_points")
  ]);
  const pointsLabel = document.querySelector("#profile-completion-points");
  if (pointsLabel && !points.error && points.data != null) {
    pointsLabel.textContent = `${points.data} completion points`;
    pointsLabel.hidden = false;
  }
  const currentUser = users.find(user => user.id === session.id) || session;
  const tasks = allTasks.filter(task => isTaskForUser(task, currentUser));
  const activities = allActivities.filter(item => item.userId === session.id);

  const nameEl = document.querySelector("#profile-name");
  const emailEl = document.querySelector("#profile-email");
  const avatarEl = document.querySelector("#profile-avatar");
  const roleEl = document.querySelector("#profile-role");
  const countEl = document.querySelector("#profile-task-count");
  const taskList = document.querySelector("#profile-task-list");

  if (nameEl) nameEl.textContent = currentUser.name;
  if (emailEl) emailEl.textContent = currentUser.email || "No email address";
  if (avatarEl) avatarEl.textContent = currentUser.name.charAt(0).toUpperCase();
  if (roleEl) roleEl.textContent = session.role === "team_lead" ? "Team lead" : "Team member";
  if (countEl) countEl.textContent = tasks.length;

  if (taskList) {
    taskList.innerHTML = tasks.length
      ? tasks.map(task => renderTaskCard(task, users, false, session)).join("")
      : '<p class="empty-state">You don’t have any tasks yet. Your assigned tasks and collaborations will appear here.</p>';
  }
  renderUpdates(document.querySelector("#profile-activity"), activities, activities.length);
}

async function renderMemberDirectory() {
  const [users, tasks, activities] = await Promise.all([
    fetchProfiles(),
    fetchTasksWithCollaborators(),
    fetchActivities()
  ]);
  const search = document.querySelector("#member-search");
  const query = search ? search.value.trim().toLowerCase() : "";
  const visibleUsers = users.filter(user => `${user.name} ${user.email || ""}`.toLowerCase().includes(query));

  const countEl = document.querySelector("#directory-count");
  const directory = document.querySelector("#member-directory");
  if (countEl) countEl.textContent = `${visibleUsers.length} ${visibleUsers.length === 1 ? "member" : "members"}`;
  if (!directory) return;

  if (!visibleUsers.length) {
    directory.innerHTML = `<p class="empty-state">${users.length ? "No team members match that search." : "No members have joined the workspace yet."}</p>`;
  } else {
    directory.innerHTML = visibleUsers.map(user => {
      const memberTasks = tasks.filter(task => isTaskForUser(task, user));
      const activeCount = memberTasks.filter(task => !isTaskCompleted(task)).length;
      const completedCount = memberTasks.filter(isTaskCompleted).length;
      const lastActivity = activities.filter(item =>
        item.userId === user.id || memberTasks.some(task => task.id === item.taskId)
      ).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))[0];

      return `<article class="directory-member-card">
        <div class="directory-member-head">
          <span class="person-avatar">${escapeHtml(user.name.charAt(0).toUpperCase())}</span>
          <div class="directory-member-name"><h2>${escapeHtml(user.name)}</h2><p>${escapeHtml(user.email || "Workspace guest")}</p></div>
        </div>
        <div class="directory-member-stats">
          <span><strong>${activeCount}</strong> active</span>
          <span><strong>${completedCount}</strong> completed</span>
        </div>
        <p class="directory-last-activity">${lastActivity ? `Last active ${escapeHtml(formatTime(lastActivity.timestamp))}` : "No activity recorded yet"}</p>
        <a class="task-workspace-link" href="member-profile.html?id=${encodeURIComponent(user.id)}">Inspect full profile <span aria-hidden="true">→</span></a>
      </article>`;
    }).join("");
  }

  if (search) {
    search.oninput = () => {
      renderMemberDirectory();
    };
  }
}

async function renderMemberInspector(session) {
  const memberId = new URLSearchParams(window.location.search).get("id");
  const [users, tasks, activities, auditHistory] = await Promise.all([
    fetchProfiles(),
    fetchTasksWithCollaborators(),
    fetchActivities(),
    fetchAuditEvents()
  ]);

  const member = users.find(user => user.id === memberId);
  if (!member) {
    showMessage(document.querySelector("#inspector-error"), "This team member could not be found.", false);
    const grid = document.querySelector(".inspector-grid");
    if (grid) grid.hidden = true;
    return;
  }

  const memberTasks = tasks.filter(task => isTaskForUser(task, member));
  const activeTasks = memberTasks.filter(task => !isTaskCompleted(task));
  const completedTasks = memberTasks.filter(isTaskCompleted);
  const collaboratorTasks = memberTasks.filter(task => !isPrimaryTaskHandler(task, member));
  const relevantAudits = auditHistory.filter(entry =>
    (Array.isArray(entry.affectedMemberIds) && entry.affectedMemberIds.includes(member.id)) ||
    entry.actorId === member.id
  );
  const relevantTaskIds = new Set([
    ...memberTasks.map(task => task.id),
    ...relevantAudits.map(entry => entry.taskId)
  ]);
  const memberActivity = activities.filter(item =>
    item.userId === member.id || (item.taskId && relevantTaskIds.has(item.taskId))
  );

  document.title = `${member.name} | Team member profile`;
  const nameEl = document.querySelector("#inspector-name");
  const emailEl = document.querySelector("#inspector-email");
  const avatarEl = document.querySelector("#inspector-avatar");
  if (nameEl) nameEl.textContent = member.name;
  if (emailEl) emailEl.textContent = member.email || "No email address";
  if (avatarEl) avatarEl.textContent = member.name.charAt(0).toUpperCase();

  const activeList = document.querySelector("#inspector-active-tasks");
  const completedList = document.querySelector("#inspector-completed-tasks");
  const collabList = document.querySelector("#inspector-collab-tasks");
  const activeCount = document.querySelector("#inspector-active-count");
  const completedCount = document.querySelector("#inspector-completed-count");
  const collaboratorCount = document.querySelector("#inspector-collaborator-count");
  const activePill = document.querySelector("#inspector-active-pill");
  const completedPill = document.querySelector("#inspector-completed-pill");

  if (activeCount) activeCount.textContent = activeTasks.length;
  if (completedCount) completedCount.textContent = completedTasks.length;
  if (collaboratorCount) collaboratorCount.textContent = collaboratorTasks.length;
  if (activePill) activePill.textContent = activeTasks.length;
  if (completedPill) completedPill.textContent = completedTasks.length;

  if (activeList) {
    activeList.innerHTML = activeTasks.length
      ? activeTasks.map(task => renderTaskCard(task, users, true, session)).join("")
      : '<p class="empty-state">No active tasks.</p>';
  }
  if (completedList) {
    completedList.innerHTML = completedTasks.length
      ? completedTasks.map(task => renderTaskCard(task, users, true, session)).join("")
      : '<p class="empty-state">No completed tasks.</p>';
  }
  if (collabList) {
    collabList.innerHTML = collaboratorTasks.length
      ? collaboratorTasks.map(task => renderTaskCard(task, users, true, session)).join("")
      : '<p class="empty-state">Not listed as a collaborator on any tasks.</p>';
  }

  renderUpdates(document.querySelector("#inspector-activity"), memberActivity, memberActivity.length);
}

// --- Task Workspace (Progress, Blocker, Version, Collaborators, Lead Controls) ---

async function initializeTaskWorkspace(session) {
  const taskId = new URLSearchParams(window.location.search).get("id");
  const errorEl = document.querySelector("#task-workspace-error");
  if (!taskId) {
    showMessage(errorEl, "No task ID was provided. Open this page using the “Open task workspace” link on the task card.", false);
    return;
  }

  const [users, tasks, auditHistory, activities] = await Promise.all([
    fetchProfiles(),
    fetchTasksWithCollaborators(),
    fetchAuditEvents(),
    fetchActivities()
  ]);

  const task = tasks.find(item => item.id === taskId);
  if (!task) {
    showMessage(errorEl, "This task could not be found.", false);
    return;
  }

  const isLead = session.role === "team_lead";
  const canAccess = isLead || isTaskForUser(task, session);
  if (!canAccess) {
    showMessage(errorEl, "You do not have access to this task workspace.", false);
    return;
  }

  await renderTaskBrief(task);

  const titleEl = document.querySelector("#workspace-task-title");
  const progressInput = document.querySelector("#progress-range");
  const progressNumber = document.querySelector("#progress-number");
  const saveForm = document.querySelector("#progress-form");
  const saveMsg = document.querySelector("#workspace-message");

  if (titleEl) titleEl.textContent = taskTitle(task);
  const statusLabel = document.querySelector("#workspace-task-status");
  if (statusLabel) statusLabel.textContent = taskStatusLabel(task);
  const cycleLabel = document.querySelector("#workspace-cycle");
  if (cycleLabel) cycleLabel.textContent = `v${Math.max(1, Number(task.cycleVersion) || 1)}`;
  const progressLabel = document.querySelector("#current-progress");
  if (progressLabel) progressLabel.textContent = `${taskProgress(task)}%`;
  const canMarkCompleted = isLead;
  const completeButton = document.querySelector("#mark-completed");
  const completionLock = document.querySelector("#completion-lock");
  const revisionForm = document.querySelector("#return-for-revision");
  const revisionReason = document.querySelector("#revision-reason");
  const revisionMessage = document.querySelector("#latest-revision-reason");
  let taskWriteInProgress = false;

  const renderReviewControls = () => {
    const completed = isTaskCompleted(task);
    if (statusLabel) statusLabel.textContent = taskStatusLabel(task);
    if (cycleLabel) cycleLabel.textContent = `v${task.cycleVersion || 1}`;
    if (saveForm) saveForm.hidden = completed;
    if (completeButton) completeButton.hidden = completed || !canMarkCompleted;
    if (revisionForm) revisionForm.hidden = !isLead || !isAwaitingReview(task);
    if (completionLock) completionLock.hidden = completed || canMarkCompleted;
    if (revisionMessage) {
      revisionMessage.hidden = !task.revision_reason;
      revisionMessage.textContent = task.revision_reason ? `Latest revision reason: ${task.revision_reason}` : "";
    }
  };

  const updateCurrentCycle = query => task.cycleVersion == null
    ? query.is("cycle_version", null)
    : query.eq("cycle_version", task.cycleVersion);
  const customProgressControl = document.querySelector("#custom-progress-control");
  const customProgressSelect = document.querySelector("#custom-progress-value");
  const blockerForm = document.querySelector("#blocker-form");
  const blockerInput = document.querySelector("#blocker-message");
  const blockerMessage = document.querySelector("#blocker-form-message");
  const blockerList = document.querySelector("#workspace-blockers");
  const blockerCount = document.querySelector("#blocker-count");
  const deadlineLabel = document.querySelector("#workspace-deadline");
  const deadlineForm = document.querySelector("#edit-deadline-form");
  const deadlineInput = document.querySelector("#edit-task-deadline");
  const deadlineMessage = document.querySelector("#edit-deadline-message");
  const renderDeadline = () => {
    if (deadlineLabel) deadlineLabel.textContent = taskDeadlineLabel(task);
  };
  if (isLead && deadlineForm && deadlineInput) {
    deadlineInput.value = deadlineInputValue(taskDueAt(task));
    deadlineForm.addEventListener("submit", async event => {
      event.preventDefault();
      const deadline = taskDateTimeFromInput(deadlineInput.value);
      if (!deadline) {
        showMessage(deadlineMessage, "Enter a valid deadline in Africa/Lagos time.", false);
        return;
      }
      const submit = deadlineForm.querySelector("button[type='submit']");
      submit.disabled = true;
      try {
        const { data, error } = await sb.from("tasks")
          .update({ deadline_at: deadline.toISOString(), due_at: deadline.toISOString() })
          .eq("id", task.id)
          .select("deadline_at")
          .maybeSingle();
        if (error || !data) throw new Error(error?.message || "No deadline was updated.");
        task.deadline_at = data.deadline_at;
        task.due_at = data.deadline_at;
        renderDeadline();
        showMessage(deadlineMessage, "Deadline saved.", true);
      } catch (error) {
        showMessage(deadlineMessage, error.message || "Could not update the deadline.", false);
      } finally {
        submit.disabled = false;
      }
    });
  }
  renderDeadline();
  const noteForm = document.querySelector("#note-form");
  const noteInput = document.querySelector("#note-message");
  const noteMessage = document.querySelector("#note-form-message");
  const taskUpdateList = document.querySelector("#task-update-list");
  renderReviewControls();
  if (progressInput) progressInput.value = taskProgress(task);
  if (progressNumber) progressNumber.value = taskProgress(task);

  if (progressInput && progressNumber && progressLabel) {
    const syncProgress = source => {
      const value = Math.min(100, Math.max(0, Number(source.value) || 0));
      progressInput.value = value;
      progressNumber.value = value;
      progressLabel.textContent = `${value}%`;
    };
    progressInput.addEventListener("input", () => syncProgress(progressInput));
    progressNumber.addEventListener("input", () => syncProgress(progressNumber));
  }
  if (customProgressControl && customProgressSelect) {
    const scale = Array.isArray(task.customProgressScale) ? task.customProgressScale : [];
    customProgressControl.hidden = scale.length === 0;
    customProgressSelect.innerHTML = '<option value="">Choose a milestone</option>' + scale.map((item, index) => {
      const label = typeof item === "string" ? item : item.label;
      const percent = typeof item === "string"
        ? (scale.length === 1 ? 100 : Math.round((index / (scale.length - 1)) * 100))
        : Number(item.percent) || 0;
      return `<option value="${percent}">${escapeHtml(label || `Milestone ${index + 1}`)} · ${percent}%</option>`;
    }).join("");
    customProgressSelect.addEventListener("change", () => {
      if (customProgressSelect.value === "" || !progressNumber) return;
      progressNumber.value = customProgressSelect.value;
      progressNumber.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  const prependWorkspaceHistory = (container, message, timestamp) => {
    if (!container) return;
    container.querySelector(".empty-state")?.remove();
    const article = document.createElement("article");
    article.className = "update-item";
    article.innerHTML = '<span class="update-marker" aria-hidden="true"></span><div class="update-copy"><p></p><time></time></div>';
    article.querySelector("p").innerHTML = `<strong>${escapeHtml(session.name || "Team member")}</strong> ${escapeHtml(message)}`;
    const time = article.querySelector("time");
    time.dateTime = timestamp;
    time.textContent = formatTime(timestamp);
    container.prepend(article);
  };

  if (noteForm && noteInput) {
    noteForm.addEventListener("submit", async event => {
      event.preventDefault();
      showMessage(noteMessage, "", false);
      const note = noteInput.value.trim();
      if (!note) {
        showMessage(noteMessage, "Enter a note before posting.", false);
        noteInput.focus();
        return;
      }

      const button = noteForm.querySelector("button[type='submit']");
      if (button) button.disabled = true;
      const summary = `posted a progress note: ${note}`;
      const timestamp = new Date().toISOString();
      try {
        await logActivity(session, summary, "task-note", task.id, taskTitle(task));
        prependWorkspaceHistory(taskUpdateList, summary, timestamp);
        noteInput.value = "";
        showMessage(noteMessage, "Progress note posted.", true);
      } catch (error) {
        showMessage(noteMessage, error.message || "Could not post the progress note.", false);
      } finally {
        if (button) button.disabled = false;
      }
    });
  }

  if (blockerForm && blockerInput) {
    blockerForm.addEventListener("submit", async event => {
      event.preventDefault();
      showMessage(blockerMessage, "", false);
      const blockerText = blockerInput.value.trim();
      if (!blockerText) {
        showMessage(blockerMessage, "Describe the issue before reporting it.", false);
        blockerInput.focus();
        return;
      }

      const button = blockerForm.querySelector("button[type='submit']");
      if (button) button.disabled = true;
      const updatedAt = new Date().toISOString();
      try {
        const { error } = await sb
          .from("tasks")
          .update({ active_blocker: blockerText, updated_at: updatedAt })
          .eq("id", task.id);
        if (error) throw new Error(error.message || "Unable to save the blocker.");

        task.activeBlocker = blockerText;
        task.updatedAt = updatedAt;
        if (blockerList) {
          blockerList.innerHTML = `<article class="update-item"><div class="update-copy"><p>${escapeHtml(blockerText)}</p></div></article>`;
        }
        if (blockerCount) blockerCount.textContent = "1 active";
        blockerInput.value = "";
        const summary = `reported a blocker: ${blockerText}`;
        prependWorkspaceHistory(taskUpdateList, summary, updatedAt);
        try {
          await logActivity(session, summary, "task-blocker", task.id, taskTitle(task));
          showMessage(blockerMessage, "Blocker reported.", true);
        } catch (error) {
          showMessage(blockerMessage, `Blocker saved, but activity could not be recorded: ${error.message}`, false);
        }
      } catch (error) {
        showMessage(blockerMessage, error.message || "Could not report the blocker.", false);
      } finally {
        if (button) button.disabled = false;
      }
    });
  }

  const leadPanel = document.querySelector("#lead-task-controls");
  const handlerSelect = document.querySelector("#workspace-handler-select");
  const collabSelect = document.querySelector("#workspace-collaborator-select");
  const collabRoleInput = document.querySelector("#workspace-collaborator-role");
  const collabForm = document.querySelector("#workspace-collaborator-form");
  const collabMsg = document.querySelector("#workspace-collaborator-message");
  const deleteOpenButton = document.querySelector("#delete-task-open");
  const deleteDialog = document.querySelector("#delete-task-dialog");
  const deleteTaskName = document.querySelector("#delete-task-name");
  const deleteMessage = document.querySelector("#delete-task-message");
  const cancelDeleteButton = document.querySelector("#cancel-delete-task");
  const confirmDeleteButton = document.querySelector("#confirm-delete-task");

  if (leadPanel) leadPanel.hidden = !isLead;
  if (deleteTaskName) deleteTaskName.textContent = taskTitle(task);

  if (isLead && handlerSelect) {
    handlerSelect.innerHTML = users
      .map(u => `<option value="${escapeHtml(u.id)}" ${u.id === task.handlerId ? "selected" : ""}>${escapeHtml(u.name)}</option>`)
      .join("");
  }

  if (isLead && collabSelect) {
    collabSelect.innerHTML = users
      .map(u => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.name)}</option>`)
      .join("");
  }

  if (saveForm && progressInput) {
    saveForm.addEventListener("submit", async event => {
      event.preventDefault();
      showMessage(saveMsg, "", false);

      if (taskWriteInProgress || isTaskCompleted(task)) return;
      taskWriteInProgress = true;
      const previousTask = { ...task };
      const nextStatus = Number(progressInput.value) > 0 || task.cycleVersion > 1 ? "In Progress" : "Assigned";
      const nextProgress = progressInput
        ? Math.min(100, Math.max(0, Number(progressInput.value) || 0))
        : taskProgress(task);
      const updatedAt = new Date().toISOString();
      const updatedPayload = {
        status: nextStatus,
        progress: nextProgress,
        updated_at: updatedAt
      };

      const submitButton = saveForm.querySelector("button[type='submit']");
      if (submitButton) submitButton.disabled = true;
      try {
        const { data: updatedTask, error } = await updateCurrentCycle(sb
          .from("tasks")
          .update(updatedPayload)
          .eq("id", task.id)
          .eq("status", previousTask.status)
          .eq("progress", previousTask.progress))
          .select("id, progress, status")
          .maybeSingle();

        if (error) throw new Error(error.message || "Unable to save task changes.");
        if (!updatedTask) {
          throw new Error("No task was updated. Check that you have permission to change this task, then reload.");
        }

        const mutatedTask = {
          ...task,
          status: updatedTask.status || nextStatus,
          progress: taskProgress(updatedTask),
          updatedAt
        };

        const summary = `updated "${taskTitle(mutatedTask)}" progress to ${mutatedTask.progress}%`;
        const auditEntry = buildTaskAuditPayload(mutatedTask, session, "updated", summary, previousTask);
        if (progressLabel) progressLabel.textContent = `${mutatedTask.progress}%`;
        task.status = mutatedTask.status;
        task.progress = mutatedTask.progress;
        task.updatedAt = updatedAt;
        renderReviewControls();
        const historyWrites = await Promise.allSettled([
          insertAuditEvent(auditEntry),
          logActivity(session, summary, "task-updated", task.id, taskTitle(mutatedTask))
        ]);
        const historyErrors = historyWrites
          .filter(result => result.status === "rejected")
          .map(result => result.reason.message || "Progress history could not be recorded.");
        if (historyErrors.length) {
          throw new Error(`Progress was saved, but its history could not be recorded: ${historyErrors.join(" ")}`);
        }
        prependWorkspaceHistory(document.querySelector("#progress-history-list"), summary, updatedAt);
        prependWorkspaceHistory(taskUpdateList, summary, updatedAt);
        showMessage(saveMsg, "Progress saved.", true);
      } catch (error) {
        showMessage(saveMsg, error.message || "Could not save progress.", false);
      } finally {
        taskWriteInProgress = false;
        if (submitButton) submitButton.disabled = false;
      }
    });
  }

  if (completeButton && canMarkCompleted) {
    completeButton.addEventListener("click", async () => {
      showMessage(saveMsg, "", false);
      if (taskWriteInProgress || isTaskCompleted(task)) return;
      taskWriteInProgress = true;
      completeButton.disabled = true;
      const previousTask = { ...task };
      const updatedAt = new Date().toISOString();
      const summary = `completed "${taskTitle(task)}"`;
      try {
        const { data: updatedTask, error } = await updateCurrentCycle(sb
          .from("tasks")
          .update({ status: "Completed", progress: 100, updated_at: updatedAt })
          .eq("id", task.id)
          .eq("status", previousTask.status)
          .eq("progress", previousTask.progress))
          .select("id, progress, status, completed_at")
          .maybeSingle();
        if (error) throw new Error(error.message || "Unable to complete this task.");
        if (!updatedTask) {
          throw new Error("No task was updated. Check that you have permission to complete this task, then reload.");
        }

        const completedTask = {
          ...task,
          status: updatedTask.status || "Completed",
          progress: taskProgress(updatedTask),
          updatedAt
        };
        if (progressInput) progressInput.value = 100;
        if (progressNumber) progressNumber.value = 100;
        if (progressLabel) progressLabel.textContent = "100%";
        Object.assign(task, completedTask);
        task.completed_at = updatedTask.completed_at || updatedAt;
        renderDeadline();
        renderReviewControls();
        const historyWrites = await Promise.allSettled([
          insertAuditEvent(buildTaskAuditPayload(completedTask, session, "completed", summary, previousTask)),
          logActivity(session, summary, "task-completed", task.id, taskTitle(task))
        ]);
        const historyErrors = historyWrites
          .filter(result => result.status === "rejected")
          .map(result => result.reason.message || "Task history could not be recorded.");
        if (historyErrors.length) {
          throw new Error(`Task was completed, but its history could not be recorded: ${historyErrors.join(" ")}`);
        }
        prependWorkspaceHistory(document.querySelector("#progress-history-list"), summary, updatedAt);
        prependWorkspaceHistory(taskUpdateList, summary, updatedAt);
        showMessage(saveMsg, "Task marked as completed.", true);
      } catch (error) {
        showMessage(saveMsg, error.message || "Could not mark the task completed.", false);
      } finally {
        taskWriteInProgress = false;
        completeButton.disabled = false;
      }
    });
  }

  if (isLead && revisionForm && revisionReason) {
    revisionForm.addEventListener("submit", async event => {
      event.preventDefault();
      if (taskWriteInProgress || !isAwaitingReview(task)) return;
      const reason = revisionReason.value.trim();
      if (!reason) {
        showMessage(saveMsg, "Enter a reason for returning this task.", false);
        revisionReason.focus();
        return;
      }

      taskWriteInProgress = true;
      const previousTask = { ...task };
      const submit = revisionForm.querySelector("button[type='submit']");
      submit.disabled = true;
      showMessage(saveMsg, "", false);
      try {
        const { data, error } = await sb.rpc("return_task_for_revision", {
          task_id: task.id,
          expected_version: task.cycleVersion || 1,
          reason
        }).single();
        if (error) throw new Error(error.message);
        Object.assign(task, {
          status: data.status,
          progress: data.progress,
          cycleVersion: data.cycle_version,
          revision_reason: data.revision_reason,
          updatedAt: data.updated_at
        });
        if (progressInput) progressInput.value = 0;
        if (progressNumber) progressNumber.value = 0;
        if (progressLabel) progressLabel.textContent = "0%";
        if (customProgressSelect) customProgressSelect.value = "";
        revisionReason.value = "";
        renderReviewControls();

        const summary = `returned "${taskTitle(task)}" for revision (v${task.cycleVersion}): ${reason}`;
        prependWorkspaceHistory(document.querySelector("#progress-history-list"), summary, task.updatedAt);
        prependWorkspaceHistory(taskUpdateList, summary, task.updatedAt);
        const history = await Promise.allSettled([
          insertAuditEvent(buildTaskAuditPayload(task, session, "updated", summary, previousTask)),
          logActivity(session, summary, "task-updated", task.id, taskTitle(task))
        ]);
        const savedHistory = history.every(result => result.status === "fulfilled");
        showMessage(saveMsg, savedHistory ? "Task returned for revision." : "Task returned, but some history could not be recorded.", savedHistory);
      } catch (error) {
        showMessage(saveMsg, error.message || "Could not return the task for revision.", false);
      } finally {
        taskWriteInProgress = false;
        submit.disabled = false;
      }
    });
  }

  if (isLead && collabForm && collabSelect) {
    collabForm.addEventListener("submit", async event => {
      event.preventDefault();
      showMessage(collabMsg, "", false);
      const memberId = collabSelect.value;
      const roleLabel = (collabRoleInput?.value || "Collaborator").trim() || "Collaborator";
      const member = users.find(u => u.id === memberId);

      try {
        const { error } = await sb
          .from("task_collaborators")
          .upsert({
            task_id: task.id,
            member_id: memberId,
            role_label: roleLabel
          }, { onConflict: "task_id,member_id" });

        if (error) throw new Error(error.message || "Unable to assign collaborator.");

        const summary = `added ${member ? member.name : "a member"} (${roleLabel}) as collaborator on "${taskTitle(task)}"`;
        await logActivity(session, summary, "collaborator-added", task.id, taskTitle(task));
        showMessage(collabMsg, "Collaborator saved.", true);
        await initializeTaskWorkspace(session);
      } catch (error) {
        showMessage(collabMsg, error.message || "Could not save collaborator.", false);
      }
    });
  }

  if (isLead && deleteOpenButton && deleteDialog instanceof HTMLDialogElement && confirmDeleteButton) {
    deleteOpenButton.addEventListener("click", () => {
      showMessage(deleteMessage, "", false);
      if (!deleteDialog.open) deleteDialog.showModal();
    });
    if (cancelDeleteButton) cancelDeleteButton.addEventListener("click", () => deleteDialog.close());

    confirmDeleteButton.addEventListener("click", async () => {
      confirmDeleteButton.disabled = true;
      try {
        const auditEntry = buildTaskAuditPayload(task, session, "deleted", `Deleted "${taskTitle(task)}"`, task);
        auditEntry.taskSnapshot.deleted = true;
        const { data: deletedTask, error } = await sb
          .from("tasks")
          .delete()
          .eq("id", task.id)
          .select("id")
          .maybeSingle();
        if (error) throw new Error(error.message || "Unable to delete task.");
        if (!deletedTask) {
          throw new Error("No task was deleted. Check that the team lead account has permission to delete tasks.");
        }

        auditEntry.taskId = null;
        auditEntry.taskSnapshot.deletedTaskId = task.id;
        const historyWrites = await Promise.allSettled([
          insertAuditEvent(auditEntry),
          logActivity(session, `deleted "${taskTitle(task)}"`, "task-deleted", null, taskTitle(task))
        ]);
        const historyErrors = historyWrites
          .filter(result => result.status === "rejected")
          .map(result => result.reason.message || "Deletion history could not be recorded.");
        window.location.replace(historyErrors.length
          ? "dashboard.html?notice=task-delete-history-warning"
          : "dashboard.html");
      } catch (error) {
        showMessage(deleteMessage, error.message || "Could not delete task.", false);
        confirmDeleteButton.disabled = false;
      }
    });
  }

  const progressEvents = auditHistory.filter(entry =>
    entry.taskId === task.id && ["updated", "completed"].includes(entry.action)
  );
  const taskActivities = activities.filter(entry => entry.taskId === task.id);
  const renderWorkspaceHistory = (container, entries, emptyMessage) => {
    if (!container) return;
    container.innerHTML = entries.length
      ? entries.map(entry => `
        <article class="update-item">
          <span class="update-marker" aria-hidden="true"></span>
          <div class="update-copy">
            <p><strong>${escapeHtml(entry.actorName || entry.userName || "Team member")}</strong> ${escapeHtml(entry.summary || entry.message || entry.action || "updated this task")}</p>
            <time datetime="${escapeHtml(entry.timestamp || "")}">${escapeHtml(formatTime(entry.timestamp))}</time>
          </div>
        </article>`).join("")
      : `<p class="empty-state">${escapeHtml(emptyMessage)}</p>`;
  };
  renderWorkspaceHistory(document.querySelector("#progress-history-list"), progressEvents, "No progress changes recorded yet.");
  renderWorkspaceHistory(taskUpdateList, taskActivities, "No team notes or updates yet.");

  let taskProgressRefreshInProgress = false;
  const refreshTaskProgress = async () => {
    if (document.hidden || taskProgressRefreshInProgress || taskWriteInProgress) return;
    taskProgressRefreshInProgress = true;
    try {
      const { data: latestTask, error } = await sb
        .from("tasks")
        .select("progress, status, updated_at, cycle_version, revision_reason, deadline_at, due_at, completed_at")
        .eq("id", task.id)
        .maybeSingle();
      if (error) throw new Error(error.message || "Unable to refresh task progress.");
      if (!latestTask) throw new Error("This task is no longer available.");

      const latestProgress = taskProgress(latestTask);
      const latestStatus = latestTask.status || "Assigned";
      if (taskWriteInProgress || Date.parse(latestTask.updated_at) < Date.parse(task.updatedAt)) return;
      const cycleChanged = latestTask.cycle_version !== task.cycleVersion;
      const hasChanged = cycleChanged || latestProgress !== taskProgress(task) || latestStatus !== task.status ||
        latestTask.revision_reason !== task.revision_reason;
      task.progress = latestProgress;
      task.status = latestStatus;
      task.updatedAt = latestTask.updated_at;
      task.cycleVersion = latestTask.cycle_version;
      task.revision_reason = latestTask.revision_reason;
      task.deadline_at = latestTask.deadline_at;
      task.due_at = latestTask.due_at || latestTask.deadline_at;
      task.completed_at = latestTask.completed_at;
      renderDeadline();

      if (hasChanged) {
        const isEditingProgress = document.activeElement === progressInput || document.activeElement === progressNumber;
        if (cycleChanged || !isEditingProgress) {
          if (progressInput) progressInput.value = latestProgress;
          if (progressNumber) progressNumber.value = latestProgress;
          if (progressLabel) progressLabel.textContent = `${latestProgress}%`;
        }
        if (cycleChanged && customProgressSelect) customProgressSelect.value = "";
        renderReviewControls();
      }

      showMessage(errorEl, "", false);
    } catch (error) {
      showMessage(errorEl, error.message || "Unable to refresh task progress.", false);
    } finally {
      taskProgressRefreshInProgress = false;
    }
  };

  if (workspaceRefreshTimer !== null) window.clearInterval(workspaceRefreshTimer);
  if (workspaceRefreshFocusHandler) window.removeEventListener("focus", workspaceRefreshFocusHandler);
  workspaceRefreshFocusHandler = refreshTaskProgress;
  window.addEventListener("focus", workspaceRefreshFocusHandler);
  workspaceRefreshTimer = window.setInterval(refreshTaskProgress, TASK_PROGRESS_REFRESH_INTERVAL_MS);

  const blocker = getTaskBlocker(task);
  if (blockerList) {
    blockerList.innerHTML = blocker
      ? `<article class="update-item"><div class="update-copy"><p>${escapeHtml(blocker)}</p></div></article>`
      : '<p class="empty-state">No active blockers.</p>';
  }
  if (blockerCount) blockerCount.textContent = blocker ? "1 active" : "0 active";
}

document.addEventListener("DOMContentLoaded", () => {
  initializePasswordVisibilityToggles();
  initializeLogin();
  initializePasswordReset();
  initializeSignup();
  initializeDashboard();
});













































































































