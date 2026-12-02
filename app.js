const USERS_KEY = "progressTrackerUsers";
const SESSION_KEY = "progressTrackerSession";
const TASKS_KEY = "progressTrackerTasks";
const ACTIVITY_KEY = "progressTrackerActivity";
const AUDIT_KEY = "progressTrackerAuditHistory";

const LEAD_ACCESS = {
  email: "lead@progresstracker.local",
  password: "LeadDemo123!",
  code: "LEAD-2026"
};

function readArray(key, label) {
  try {
    const stored = localStorage.getItem(key);
    if (!stored) return [];
    const value = JSON.parse(stored);
    if (!Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new Error(`Unable to read ${label} saved in this browser.`);
  }
}

function getUsers() {
  return readArray(USERS_KEY, "team members");
}

function showMessage(element, message, isSuccess) {
  if (!element) return;
  element.textContent = message;
  element.classList.toggle("success", isSuccess);
}

function addActivity(user, message, type) {
  const activity = readArray(ACTIVITY_KEY, "team activity");
  activity.push({
    id: window.crypto.randomUUID(),
    userId: user.id,
    userName: user.name,
    message,
    type,
    timestamp: new Date().toISOString()
  });
  localStorage.setItem(ACTIVITY_KEY, JSON.stringify(activity));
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

function createTaskAuditEntry(task, actor, action, summary, previousTask) {
  const priorParticipants = previousTask ? getTaskParticipantIds(previousTask) : [];
  const currentParticipants = getTaskParticipantIds(task);
  return {
    id: window.crypto.randomUUID(),
    taskId: task.id,
    taskTitle: taskTitle(task),
    action,
    summary,
    actorId: actor.id,
    actorName: actor.name,
    timestamp: new Date().toISOString(),
    urgency: task.urgency || task.priority || "blue",
    status: task.status || "Assigned",
    assignedAt: task.assignedAt || task.createdAt || "",
    cycleVersion: Math.max(1, Number(task.cycleVersion) || 1),
    handlerId: task.handlerId || task.primaryHandlerId || task.userId || "",
    handlerName: task.handlerName || task.primaryHandlerName || "",
    affectedMemberIds: Array.from(new Set([...priorParticipants, ...currentParticipants])),
    taskSnapshot: {
      title: taskTitle(task),
      urgency: task.urgency || task.priority || "blue",
      status: task.status || "Assigned",
      assignedAt: task.assignedAt || task.createdAt || "",
      cycleVersion: Math.max(1, Number(task.cycleVersion) || 1),
      handlerId: task.handlerId || task.primaryHandlerId || task.userId || "",
      handlerName: task.handlerName || task.primaryHandlerName || "",
      collaborators: Array.isArray(task.collaborators) ? task.collaborators.map(collaborator =>
        typeof collaborator === "string" ? collaborator : collaborator ? {
          id: collaborator.id || collaborator.userId || "",
          name: collaborator.name || "Team member",
          roleLabel: collaborator.roleLabel || "Collaborator"
        } : "") : []
    }
  };
}

function writeStorageBatch(entries) {
  const snapshots = entries.map(([key]) => [key, localStorage.getItem(key)]);
  try {
    entries.forEach(([key, value]) => localStorage.setItem(key, JSON.stringify(value)));
  } catch (error) {
    try {
      snapshots.forEach(([key, value]) => {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      });
    } catch (rollbackError) {
      throw new Error(`The change could not be saved or rolled back: ${rollbackError.message}`);
    }
    throw error;
  }
}

function persistTaskManagementChange(taskId, actor, action, summary, mutate) {
  const tasks = readArray(TASKS_KEY, "tasks");
  const taskIndex = tasks.findIndex(task => task.id === taskId);
  if (taskIndex < 0) throw new Error("This task is no longer available.");
  const task = tasks[taskIndex];
  const previousTask = JSON.parse(JSON.stringify(task));
  mutate(task);
  const audit = createTaskAuditEntry(task, actor, action, summary, previousTask);
  if (!Array.isArray(task.auditHistory)) task.auditHistory = [];
  task.auditHistory.push(audit);
  tasks[taskIndex] = task;

  const auditHistory = readArray(AUDIT_KEY, "task audit history");
  auditHistory.push(audit);
  const activity = readArray(ACTIVITY_KEY, "team activity");
  activity.push({
    id: window.crypto.randomUUID(),
    userId: actor.id,
    userName: actor.name,
    taskId,
    taskTitle: taskTitle(task),
    message: summary,
    type: `task-${action}`,
    timestamp: audit.timestamp
  });
  writeStorageBatch([
    [TASKS_KEY, tasks],
    [AUDIT_KEY, auditHistory],
    [ACTIVITY_KEY, activity]
  ]);
  return task;
}

function deleteManagedTask(taskId, actor) {
  const tasks = readArray(TASKS_KEY, "tasks");
  const taskIndex = tasks.findIndex(task => task.id === taskId);
  if (taskIndex < 0) throw new Error("This task is no longer available.");
  const task = tasks[taskIndex];
  const audit = createTaskAuditEntry(task, actor, "deleted", `Deleted "${taskTitle(task)}"`, task);
  audit.taskSnapshot.deleted = true;
  const auditHistory = readArray(AUDIT_KEY, "task audit history");
  auditHistory.push(audit);
  const activity = readArray(ACTIVITY_KEY, "team activity");
  activity.push({
    id: window.crypto.randomUUID(),
    userId: actor.id,
    userName: actor.name,
    taskId,
    taskTitle: taskTitle(task),
    message: `deleted "${taskTitle(task)}"`,
    type: "task-deleted",
    timestamp: audit.timestamp
  });
  tasks.splice(taskIndex, 1);
  writeStorageBatch([
    [TASKS_KEY, tasks],
    [AUDIT_KEY, auditHistory],
    [ACTIVITY_KEY, activity]
  ]);
  return audit;
}

async function hashPassword(password) {
  if (!window.crypto || !window.crypto.subtle) {
    throw new Error("Secure password hashing is unavailable in this browser. Open the app through localhost or HTTPS.");
  }

  const bytes = new TextEncoder().encode(password);
  const digest = await window.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function startSession(user, role) {
  const session = {
    id: user.id,
    name: user.name,
    email: user.email || "",
    role: role || user.role || "member"
  };
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return session;
}

function getSession() {
  try {
    const stored = sessionStorage.getItem(SESSION_KEY);
    return stored ? JSON.parse(stored) : null;
  } catch {
    throw new Error("Unable to read your current session.");
  }
}

function displayNameFromEmail(email) {
  if (!email) return "Guest Member";
  const localPart = email.split("@")[0].replace(/[._+-]+/g, " ").trim();
  return localPart.replace(/\b\w/g, character => character.toUpperCase()) || "Team Member";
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
  return String(task.status || "In Progress").toLowerCase();
}

function taskProgress(task) {
  const progress = Number(task.progress ?? task.progressPercent ?? 0);
  return Number.isFinite(progress) ? Math.min(100, Math.max(0, progress)) : 0;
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

function getTaskBlocker(task) {
  const blockerSources = [task.activeBlocker, task.blocker, task.blockers];
  return blockerSources.flatMap(source => {
    if (Array.isArray(source)) {
      return source.filter(item => item && (typeof item === "string" || item.active !== false))
        .map(item => typeof item === "string" ? item : item.message || item.text || "");
    }
    return typeof source === "string" && source ? [source] : [];
  }).filter(Boolean).join(", ");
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

function renderTaskCard(task, users, isLead, session) {
  const handlerId = task.handlerId || task.primaryHandlerId || task.userId;
  const handler = users.find(user => user.id === handlerId);
  const handlerName = task.handlerName || task.primaryHandlerName || (handler && handler.name) || "Unassigned";
  const progress = taskProgress(task);
  const blocker = getTaskBlocker(task);
  const status = taskStatus(task);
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
  const previousCycles = Array.isArray(task.cycleHistory) ? task.cycleHistory.filter(Boolean) : [];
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
          <span class="task-state">${escapeHtml(status.replace(/[-_]/g, " "))}</span>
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
      ${previousCycles.length ? `<details class="task-cycle-history"><summary>Previous cycles (${previousCycles.length})</summary><ul>${previousCycles.map(cycle => {
        const version = Math.max(1, Number(cycle.version) || 1);
        const assigned = cycle.assignedAt ? ` · Assigned ${formatTime(cycle.assignedAt)}` : "";
        return `<li>v${version} · ${escapeHtml(cycle.status || "Completed")} · ${Number(cycle.progress) || 0}%${escapeHtml(assigned)}</li>`;
      }).join("")}</ul></details>` : ""}
      ${collaboratorNames.length ? `<p class="task-collaborators"><strong>Collaborators:</strong> ${escapeHtml(collaboratorNames.join(", "))}</p>` : ""}
      ${task.assignedAt ? `<p class="task-assigned">Assigned ${escapeHtml(formatTime(task.assignedAt))}</p>` : ""}
      ${blocker ? `<p class="blocker-note"><strong>Blocker</strong> ${escapeHtml(blocker)}</p>` : ""}
      ${isLead && task.updatedAt ? `<p class="task-updated">Updated ${escapeHtml(formatTime(task.updatedAt))}</p>` : ""}
      ${canOpenWorkspace ? `<a class="task-workspace-link" href="task-workspace.html?id=${encodeURIComponent(task.id)}">Open task workspace <span aria-hidden="true">→</span></a>` : ""}
    </article>`;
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

function renderUpdates(container, activities, limit) {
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

function initializeLogin() {
  const form = document.querySelector("#login-form");
  if (!form) return;

  const message = document.querySelector("#login-message");
  form.addEventListener("submit", async event => {
    event.preventDefault();
    message.classList.remove("success");
    message.textContent = "";
    if (!form.reportValidity()) return;

    const email = form.elements.email.value.trim().toLowerCase();
    const password = form.elements.password.value;

    try {
      const users = getUsers();
      const existingUser = email ? users.find(account => account.email === email) : null;

      if (existingUser) {
        const passwordHash = await hashPassword(password);
        if (existingUser.passwordHash && existingUser.passwordHash !== passwordHash) {
          showMessage(message, "That password doesn't match this account.", false);
          return;
        }
        startSession(existingUser);
        addActivity(existingUser, "signed in to the workspace", "login");
      } else {
        const guest = {
          id: window.crypto.randomUUID(),
          name: displayNameFromEmail(email),
          email,
          role: "member",
          guest: true,
          joinedAt: new Date().toISOString()
        };
        users.push(guest);
        localStorage.setItem(USERS_KEY, JSON.stringify(users));
        startSession(guest);
        addActivity(guest, "joined the workspace", "join");
      }

      window.location.assign("dashboard.html");
    } catch (error) {
      showMessage(message, error.message || "Sign in could not be completed. Please try again.", false);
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
      const users = getUsers();
      if (users.some(account => account.email === email)) {
        showMessage(message, "An account with this email already exists. Try signing in instead.", false);
        return;
      }

      const user = {
        id: window.crypto.randomUUID(),
        name,
        email,
        role: "member",
        passwordHash: await hashPassword(password),
        joinedAt: new Date().toISOString()
      };
      users.push(user);
      localStorage.setItem(USERS_KEY, JSON.stringify(users));
      startSession(user);
      addActivity(user, "created an account and joined the workspace", "join");
      window.location.assign("dashboard.html");
    } catch (error) {
      showMessage(message, error.message || "Your account could not be created. Please try again.", false);
    }
  });
}

function initializeDashboard() {
  const page = document.body.dataset.page;
  if (!["dashboard", "profile", "task-workspace", "team-members", "member-profile"].includes(page)) return;

  let session;
  try {
    session = getSession();
  } catch (error) {
    const target = document.querySelector("#dashboard-error, #profile-error, #task-workspace-error, #directory-error, #inspector-error");
    showMessage(target, error.message, false);
    return;
  }
  if (!session) {
    window.location.replace("index.html");
    return;
  }

  document.querySelectorAll("#account-name").forEach(element => element.textContent = session.name);
  document.querySelectorAll("#user-avatar").forEach(element => element.textContent = session.name.charAt(0).toUpperCase());
  document.querySelectorAll(".lead-only-nav").forEach(element => element.hidden = session.role !== "team_lead");
  document.querySelectorAll("#sign-out").forEach(button => button.addEventListener("click", () => {
    sessionStorage.removeItem(SESSION_KEY);
    window.location.assign("index.html");
  }));

  if (page === "profile") {
    try {
      renderProfile(session);
    } catch (error) {
      showMessage(document.querySelector("#profile-error"), error.message || "Your profile could not be loaded.", false);
    }
    return;
  }

  if (page === "task-workspace") {
    try {
      initializeTaskWorkspace(session);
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
      if (page === "team-members") renderMemberDirectory();
      else renderMemberInspector(session);
      window.addEventListener("storage", event => {
        if (![USERS_KEY, TASKS_KEY, ACTIVITY_KEY, AUDIT_KEY].includes(event.key)) return;
        if (page === "team-members") renderMemberDirectory();
        else renderMemberInspector(session);
      });
    } catch (error) {
      const target = page === "team-members" ? "#directory-error" : "#inspector-error";
      showMessage(document.querySelector(target), error.message || "The team member information could not be loaded.", false);
    }
    return;
  }

  try {
    renderDashboard(session);
    initializeLeadLogin(session);
    if (session.role === "team_lead") initializeTaskCreation(session);
    window.addEventListener("storage", event => {
      if (![USERS_KEY, TASKS_KEY, ACTIVITY_KEY, AUDIT_KEY].includes(event.key)) return;
      try {
        renderDashboard(session);
      } catch (error) {
        showMessage(document.querySelector("#dashboard-error"), error.message || "The team feed could not be refreshed.", false);
      }
    });
  } catch (error) {
    showMessage(document.querySelector("#dashboard-error"), error.message || "The dashboard could not be loaded.", false);
  }
}

function renderDashboard(session) {
  const isLead = session.role === "team_lead";
  const users = getUsers();
  const tasks = readArray(TASKS_KEY, "tasks");
  const activities = readArray(ACTIVITY_KEY, "team activity");
  const activeTasks = tasks.filter(task => !["completed", "complete", "done"].includes(taskStatus(task)));
  const completedTasks = tasks.filter(task => ["completed", "complete", "done"].includes(taskStatus(task)));

  document.querySelector("#dashboard-title").textContent = isLead ? "Team Lead Dashboard" : `Good to see you, ${session.name}`;
  document.querySelector("#dashboard-subtitle").textContent = isLead
    ? "See what everyone is working on and review the team’s activity history."
    : "Here’s what your team is working on.";

  const leadMetrics = document.querySelector("#lead-metrics");
  const leadButton = document.querySelector("#team-lead-open");
  const createTaskButton = document.querySelector("#create-task-open");
  leadMetrics.hidden = !isLead;
  leadButton.hidden = isLead;
  createTaskButton.hidden = !isLead;
  if (isLead) {
    document.querySelector("#active-count").textContent = activeTasks.length;
    document.querySelector("#completed-count").textContent = completedTasks.length;
    document.querySelector("#member-count").textContent = users.length;
    document.querySelector("#updates-title").textContent = "Team history";
    document.querySelector("#updates-eyebrow").textContent = "All recorded actions";
    document.querySelector("#people-description").textContent = "Everyone registered in this workspace.";
  }

  const taskFeed = document.querySelector("#task-feed");
  const visibleTasks = isLead ? tasks : activeTasks;
  if (visibleTasks.length) {
    taskFeed.innerHTML = visibleTasks.map(task => renderTaskCard(task, users, isLead, session)).join("");
  } else {
    taskFeed.innerHTML = `<p class="empty-state">${isLead
      ? "No tasks have been created yet. Once tasks and updates are recorded, this dashboard will show what the team has done and what is in progress."
      : "No tasks are in progress yet. When tasks are assigned, everyone will be able to see the current work, progress, and blockers here."}</p>`;
  }

  document.querySelector("#people-count").textContent = users.length;
  const peopleList = document.querySelector("#people-list");
  if (!users.length) {
    peopleList.innerHTML = '<p class="empty-state">No team members yet.</p>';
  } else {
    peopleList.innerHTML = users.map(user => {
      const personalTasks = tasks.filter(task => isTaskForUser(task, user));
      const inProgressCount = personalTasks.filter(task => !["completed", "complete", "done"].includes(taskStatus(task))).length;
      return `<article class="person-row">
        <span class="person-avatar">${escapeHtml(user.name.charAt(0).toUpperCase())}</span>
        <span class="person-info"><strong>${escapeHtml(user.name)}</strong><small>${inProgressCount ? `${inProgressCount} active ${inProgressCount === 1 ? "task" : "tasks"}` : "Nothing active yet"}</small></span>
        ${user.id === session.id ? '<span class="you-label">You</span>' : ""}
      </article>`;
    }).join("");
  }

  document.querySelector("#updates-count").textContent = activities.length;
  renderUpdates(document.querySelector("#updates-list"), activities, isLead ? activities.length : 8);

  const memberWorkspace = document.querySelector("#member-workspace-section");
  memberWorkspace.hidden = isLead;
  if (!isLead) {
    const myTasks = tasks.filter(task => isTaskForUser(task, session));
    document.querySelector("#my-workspace-count").textContent = myTasks.length;
    document.querySelector("#my-workspace-list").innerHTML = myTasks.length
      ? myTasks.map(task => renderTaskCard(task, users, false, session)).join("")
      : '<p class="empty-state">You have no assigned or collaborator tasks yet.</p>';
  }
}

function renderProfile(session) {
  const users = getUsers();
  const currentUser = users.find(user => user.id === session.id) || session;
  const tasks = readArray(TASKS_KEY, "tasks").filter(task => isTaskForUser(task, currentUser));
  const activities = readArray(ACTIVITY_KEY, "team activity").filter(item => item.userId === session.id);
  document.querySelector("#profile-name").textContent = currentUser.name;
  document.querySelector("#profile-email").textContent = currentUser.email || "No email address";
  document.querySelector("#profile-avatar").textContent = currentUser.name.charAt(0).toUpperCase();
  document.querySelector("#profile-role").textContent = session.role === "team_lead" ? "Team lead" : "Team member";
  document.querySelector("#profile-task-count").textContent = tasks.length;

  const taskList = document.querySelector("#profile-task-list");
  taskList.innerHTML = tasks.length
    ? tasks.map(task => renderTaskCard(task, users, false, session)).join("")
    : '<p class="empty-state">You don’t have any tasks yet. Your assigned tasks and collaborations will appear here.</p>';
  renderUpdates(document.querySelector("#profile-activity"), activities, activities.length);
}

function renderMemberDirectory() {
  const users = getUsers();
  const tasks = readArray(TASKS_KEY, "tasks");
  const activities = readArray(ACTIVITY_KEY, "team activity");
  const search = document.querySelector("#member-search");
  const query = search.value.trim().toLowerCase();
  const visibleUsers = users.filter(user => `${user.name} ${user.email || ""}`.toLowerCase().includes(query));
  document.querySelector("#directory-count").textContent = `${visibleUsers.length} ${visibleUsers.length === 1 ? "member" : "members"}`;
  const directory = document.querySelector("#member-directory");

  if (!visibleUsers.length) {
    directory.innerHTML = `<p class="empty-state">${users.length ? "No team members match that search." : "No members have joined the workspace yet."}</p>`;
    return;
  }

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

  search.oninput = renderMemberDirectory;
}

function renderMemberInspector(session) {
  const memberId = new URLSearchParams(window.location.search).get("id");
  const users = getUsers();
  const member = users.find(user => user.id === memberId);
  if (!member) {
    showMessage(document.querySelector("#inspector-error"), "This team member could not be found.", false);
    document.querySelector(".inspector-grid").hidden = true;
    return;
  }

  const tasks = readArray(TASKS_KEY, "tasks");
  const activities = readArray(ACTIVITY_KEY, "team activity");
  const auditHistory = readArray(AUDIT_KEY, "task audit history");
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
  document.querySelector("#inspector-name").textContent = member.name;
  document.querySelector("#inspector-email").textContent = member.email || "No email address";
  document.querySelector("#inspector-avatar").textContent = member.name.charAt(0).toUpperCase();
  document.querySelector("#inspector-role").textContent = `${member.role === "team_lead" ? "Team lead" : "Team member"}${member.joinedAt ? ` · Joined ${formatTime(member.joinedAt)}` : ""}`;
  document.querySelector("#inspector-active-count").textContent = activeTasks.length;
  document.querySelector("#inspector-completed-count").textContent = completedTasks.length;
  document.querySelector("#inspector-collaborator-count").textContent = collaboratorTasks.length;
  document.querySelector("#inspector-active-pill").textContent = activeTasks.length;
  document.querySelector("#inspector-completed-pill").textContent = completedTasks.length;

  document.querySelector("#inspector-active-tasks").innerHTML = activeTasks.length
    ? activeTasks.map(task => renderTaskCard(task, users, true, session)).join("")
    : '<p class="empty-state">No active assignments.</p>';
  document.querySelector("#inspector-completed-tasks").innerHTML = completedTasks.length
    ? completedTasks.map(task => renderTaskCard(task, users, true, session)).join("")
    : '<p class="empty-state">No completed assignments yet.</p>';
  renderUpdates(document.querySelector("#inspector-activity"), memberActivity, memberActivity.length);

  document.querySelector("#inspector-audit").innerHTML = relevantAudits.length
    ? relevantAudits.slice().sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)).map(entry => `
      <article class="inspector-audit-entry">
        <div class="task-update-entry-top">
          <strong>${escapeHtml(entry.taskTitle || entry.taskSnapshot?.title || "Task")}</strong>
          <span>${escapeHtml(String(entry.action || "updated").replace(/_/g, " "))}</span>
        </div>
        <p>${escapeHtml(entry.summary || "Task updated")}</p>
        <small>${escapeHtml(entry.actorName || "Team Lead")} · v${Math.max(1, Number(entry.cycleVersion) || 1)} · ${escapeHtml(formatTime(entry.timestamp))}</small>
        ${entry.taskSnapshot ? `<p class="audit-task-meta">${escapeHtml(entry.taskSnapshot.status || "Assigned")} · ${escapeHtml(entry.taskSnapshot.urgency || "Standard")} · Assigned ${escapeHtml(formatTime(entry.taskSnapshot.assignedAt))}${entry.taskSnapshot.deleted ? " · Deleted" : ""}</p>` : ""}
      </article>`).join("")
    : '<p class="empty-state">No task management changes have been recorded for this member.</p>';
  document.querySelector("#inspector-error").textContent = "";
}

function getActiveTaskBlockers(task) {
  const entries = [];
  for (const source of [task.blockers, task.activeBlocker, task.blocker]) {
    const values = Array.isArray(source) ? source : source ? [source] : [];
    for (const value of values) {
      if (!value || (typeof value === "object" && value.active === false)) continue;
      entries.push(typeof value === "string" ? { message: value } : value);
    }
  }
  const seen = new Set();
  return entries.filter(entry => {
    const key = entry.id || entry.message || entry.text;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function isTaskCompleted(task) {
  return ["completed", "complete", "done"].includes(taskStatus(task));
}

function initializeTaskWorkspace(session) {
  const taskId = new URLSearchParams(window.location.search).get("id");
  const errorElement = document.querySelector("#task-workspace-error");
  const workspaceGrid = document.querySelector("#task-workspace-grid");
  const isLeadSession = session.role === "team_lead";
  let task = null;
  let isPrimaryHandler = false;
  let canParticipate = false;

  function showUnavailable(message) {
    workspaceGrid.hidden = true;
    showMessage(errorElement, message, false);
  }

  function refreshWorkspace() {
    const tasks = readArray(TASKS_KEY, "tasks");
    const users = getUsers();
    task = tasks.find(item => item.id === taskId);
    if (!task) {
      showUnavailable("This task could not be found.");
      return;
    }

    isPrimaryHandler = isPrimaryTaskHandler(task, session);
    const collaborator = getTaskCollaborator(task, session);
    canParticipate = isPrimaryHandler || Boolean(collaborator);
    const isLead = isLeadSession;
    if (!isLead && !canParticipate) {
      showUnavailable("You can only open tasks assigned to you as the primary handler or a collaborator.");
      return;
    }

    workspaceGrid.hidden = false;
    errorElement.textContent = "";
    document.title = `${taskTitle(task)} | Task workspace`;
    document.querySelector("#workspace-task-title").textContent = taskTitle(task);
    document.querySelector("#document-task-title").textContent = taskTitle(task);
    document.querySelector("#workspace-task-status").textContent = task.status || "Assigned";
    document.querySelector("#workspace-cycle").textContent = `v${Math.max(1, Number(task.cycleVersion) || 1)}`;

    const urgency = normalizeUrgency(task.urgency || task.priority || "Standard");
    const urgencyLabels = { red: "Critical", yellow: "High", blue: "Standard" };
    const urgencyBadge = document.querySelector("#workspace-urgency");
    urgencyBadge.textContent = urgencyLabels[urgency] || urgency;
    urgencyBadge.className = `urgency-badge urgency-${escapeHtml(urgency)}`;

    const handler = users.find(user => user.id === (task.handlerId || task.primaryHandlerId));
    const handlerName = task.handlerName || task.primaryHandlerName || (handler && handler.name) || "Unassigned";
    const collaborators = Array.isArray(task.collaborators) ? task.collaborators : [];
    const collaboratorNames = collaborators.map(item => {
      if (!item) return "";
      if (typeof item === "string") {
        const member = users.find(user => user.id === item);
        return member ? member.name : "Team member";
      }
      return `${item.name || "Team member"}${item.roleLabel ? ` (${item.roleLabel})` : ""}`;
    }).filter(Boolean);
    document.querySelector("#workspace-task-meta").textContent =
      `Primary handler: ${handlerName} · Collaborators: ${collaboratorNames.join(", ") || "None"} · Assigned ${formatTime(task.assignedAt)}`;

    const roleLabel = isLead ? "Team Lead · read-only view" : isPrimaryHandler
      ? "Primary handler workspace"
      : `Collaborator workspace${collaborator && collaborator.roleLabel ? ` · ${collaborator.roleLabel}` : ""}`;
    document.querySelector("#workspace-role").textContent = roleLabel;
    document.querySelector("#lead-task-controls").hidden = !isLead;
    if (isLead) {
      document.querySelector("#lead-task-urgency").value = ["red", "yellow", "blue"].includes(urgency) ? urgency : "blue";
      document.querySelector("#current-assignee").textContent = handlerName;
      document.querySelector("#lead-collaborator-list").innerHTML = collaborators.map(item => {
        const userId = typeof item === "string" ? item : item.id || item.userId;
        const member = users.find(user => user.id === userId);
        const name = typeof item === "string" ? (member && member.name) || "Team member" : item.name || (member && member.name) || "Team member";
        const role = typeof item === "string" ? "Collaborator" : item.roleLabel || "Collaborator";
        return `<div class="lead-collaborator-row" data-collaborator-id="${escapeHtml(userId || "")}">
          <span><strong>${escapeHtml(name)}</strong><small>Role label</small></span>
          <input class="lead-collaborator-role" data-collaborator-role="${escapeHtml(userId || "")}" maxlength="40" value="${escapeHtml(role)}" aria-label="Role label for ${escapeHtml(name)}">
          <button class="remove-collaborator" type="button" data-lead-remove-collaborator="${escapeHtml(userId || "")}" aria-label="Remove ${escapeHtml(name)} as collaborator">×</button>
        </div>`;
      }).join("") || '<p class="empty-state">No collaborators assigned.</p>';
    }
    const brief = String(task.briefHtml || "");
    document.querySelector("#task-brief-content").innerHTML = brief
      ? sanitizeRichText(brief)
      : '<p class="empty-state">No task brief was attached to this assignment.</p>';

    const progress = taskProgress(task);
    document.querySelector("#current-progress").textContent = `${progress}%`;
    document.querySelector("#progress-range").value = progress;
    document.querySelector("#progress-number").value = progress;
    const customScale = Array.isArray(task.customProgressScale) ? task.customProgressScale : [];
    const customControl = document.querySelector("#custom-progress-control");
    const customSelect = document.querySelector("#custom-progress-value");
    customControl.hidden = !customScale.length;
    customSelect.innerHTML = '<option value="">Choose a milestone</option>' + customScale.map((milestone, index) => {
      const label = typeof milestone === "string" ? milestone : milestone.label;
      const percent = typeof milestone === "string" ? "" : milestone.percent;
      return `<option value="${index}" data-label="${escapeHtml(label || `Milestone ${index + 1}`)}" data-percent="${escapeHtml(percent ?? "")}">${escapeHtml(label || `Milestone ${index + 1}`)}${percent === "" ? "" : ` · ${escapeHtml(percent)}%`}</option>`;
    }).join("");
    const selectedMilestone = customScale.findIndex(milestone => {
      const label = typeof milestone === "string" ? milestone : milestone.label;
      return label === task.customProgressValue;
    });
    if (selectedMilestone >= 0) customSelect.value = String(selectedMilestone);

    const completed = isTaskCompleted(task);
    document.querySelector("#progress-form").hidden = isLead || !canParticipate || completed;
    document.querySelector("#note-form").hidden = isLead || !canParticipate;
    document.querySelector("#blocker-form").hidden = isLead || !canParticipate;
    document.querySelector("#mark-completed").hidden = isLead || !isPrimaryHandler || completed;
    document.querySelector("#start-new-cycle").hidden = isLead || !isPrimaryHandler || !completed;
    document.querySelector("#completion-lock").hidden = isLead || isPrimaryHandler;
    document.querySelector("#completion-lock").textContent = completed
      ? "Only the primary task handler can start another cycle or change completion."
      : "Only the primary task handler can mark this task completed.";

    const blockers = getActiveTaskBlockers(task);
    document.querySelector("#blocker-count").textContent = `${blockers.length} active`;
    document.querySelector("#workspace-blockers").innerHTML = blockers.length
      ? blockers.slice().reverse().map(blocker => `
        <article class="workspace-blocker">
          <strong>${escapeHtml(blocker.userName || blocker.reportedBy || "Team member")} reported a blocker</strong>
          <p>${escapeHtml(blocker.message || blocker.text || "")}</p>
          <time>${escapeHtml(formatTime(blocker.timestamp))}</time>
        </article>`).join("")
      : '<p class="empty-state">No active issues or blockers have been reported.</p>';

    const updates = Array.isArray(task.updates) ? task.updates : [];
    document.querySelector("#task-update-list").innerHTML = updates.length
      ? updates.slice().reverse().map(update => `
        <article class="task-update-entry ${update.type === "blocker" ? "is-blocker" : ""}">
          <div class="task-update-entry-top">
            <strong>${escapeHtml(update.userName || "Team member")}</strong>
            <span>${escapeHtml(update.type === "blocker" ? "Blocker" : update.type === "completion" ? "Completed" : update.type === "note" ? "Progress note" : update.type === "cycle" ? "New cycle" : "Progress")}</span>
          </div>
          <p>${escapeHtml(update.message || "")}</p>
          <time>${escapeHtml(formatTime(update.timestamp))}</time>
        </article>`).join("")
      : '<p class="empty-state">Progress notes and reports will appear here.</p>';

    const progressHistory = Array.isArray(task.progressHistory) ? task.progressHistory : [];
    document.querySelector("#progress-history-list").innerHTML = progressHistory.length
      ? progressHistory.slice().reverse().map(entry => `
        <article class="history-entry">
          <span class="history-dot" aria-hidden="true"></span>
          <div><strong>${escapeHtml(entry.userName || "Team member")}</strong>
            <p>${entry.completed ? "Marked the task completed" : `Updated progress to ${Number(entry.progress) || 0}%`}${entry.customProgressValue ? ` · ${escapeHtml(entry.customProgressValue)}` : ""}</p>
            <small>v${Math.max(1, Number(entry.cycleVersion) || 1)} · ${escapeHtml(formatTime(entry.timestamp))}</small>
          </div>
        </article>`).join("")
      : '<p class="empty-state">No progress changes have been recorded yet.</p>';

    const cycles = Array.isArray(task.cycleHistory) ? task.cycleHistory : [];
    document.querySelector("#cycle-history-list").innerHTML = cycles.length
      ? cycles.slice().reverse().map(cycle => `
        <details class="cycle-history-entry">
          <summary><strong>Cycle v${Math.max(1, Number(cycle.version) || 1)}</strong><span>${escapeHtml(cycle.status || "Completed")} · ${Number(cycle.progress) || 0}%</span></summary>
          <p>Assigned ${escapeHtml(formatTime(cycle.assignedAt))}${cycle.completedAt ? ` · Completed ${escapeHtml(formatTime(cycle.completedAt))}` : ""}</p>
          <small>${(cycle.updates || []).length} update(s) · ${(cycle.progressHistory || []).length} progress change(s)</small>
          ${(cycle.updates || []).length ? `<ul>${cycle.updates.map(update => `<li><strong>${escapeHtml(update.userName || "Team member")}</strong> ${escapeHtml(update.message || "")} · ${escapeHtml(formatTime(update.timestamp))}</li>`).join("")}</ul>` : ""}
        </details>`).join("")
      : '<p class="empty-state">A new cycle will be recorded here if this task starts another round.</p>';

    const taskAudits = Array.isArray(task.auditHistory)
      ? task.auditHistory
      : readArray(AUDIT_KEY, "task audit history").filter(entry => entry.taskId === task.id);
    document.querySelector("#task-audit-list").innerHTML = taskAudits.length
      ? taskAudits.slice().reverse().map(entry => `
        <article class="inspector-audit-entry">
          <div class="task-update-entry-top"><strong>${escapeHtml(entry.actorName || "Team Lead")}</strong><span>${escapeHtml(String(entry.action || "updated").replace(/_/g, " "))}</span></div>
          <p>${escapeHtml(entry.summary || "Task updated")}</p>
          <small>${escapeHtml(formatTime(entry.timestamp))}</small>
        </article>`).join("")
      : '<p class="empty-state">No management changes have been recorded.</p>';
  }

  function saveChange(change, type, activityMessage) {
    let taskSnapshot;
    let activitySnapshot;
    try {
      const tasks = readArray(TASKS_KEY, "tasks");
      const index = tasks.findIndex(item => item.id === taskId);
      if (index < 0) throw new Error("This task is no longer available.");
      const latestTask = tasks[index];
      if (session.role !== "team_lead" && !isTaskForUser(latestTask, session)) {
        throw new Error("You no longer have access to update this task.");
      }
      change(latestTask);
      latestTask.updatedAt = new Date().toISOString();
      tasks[index] = latestTask;

      const activity = readArray(ACTIVITY_KEY, "team activity");
      activity.push({
        id: window.crypto.randomUUID(),
        userId: session.id,
        userName: session.name,
        taskId,
        taskTitle: taskTitle(latestTask),
        cycleVersion: Math.max(1, Number(latestTask.cycleVersion) || 1),
        message: activityMessage(latestTask),
        type,
        timestamp: latestTask.updatedAt
      });

      taskSnapshot = localStorage.getItem(TASKS_KEY);
      activitySnapshot = localStorage.getItem(ACTIVITY_KEY);
      localStorage.setItem(TASKS_KEY, JSON.stringify(tasks));
      localStorage.setItem(ACTIVITY_KEY, JSON.stringify(activity));
    } catch (error) {
      try {
        if (taskSnapshot === null) localStorage.removeItem(TASKS_KEY);
        else if (taskSnapshot !== undefined) localStorage.setItem(TASKS_KEY, taskSnapshot);
        if (activitySnapshot === null) localStorage.removeItem(ACTIVITY_KEY);
        else if (activitySnapshot !== undefined) localStorage.setItem(ACTIVITY_KEY, activitySnapshot);
      } catch (rollbackError) {
        showMessage(document.querySelector("#workspace-message"), `The update could not be saved or rolled back: ${rollbackError.message}`, false);
        return false;
      }
      showMessage(document.querySelector("#workspace-message"), error.message || "Your update could not be saved.", false);
      return false;
    }
    try {
      refreshWorkspace();
    } catch (error) {
      showMessage(document.querySelector("#workspace-message"), `Your update was saved, but the workspace could not refresh: ${error.message}`, false);
      return true;
    }
    showMessage(document.querySelector("#workspace-message"), "Saved. The team can see your update.", true);
    return true;
  }

  refreshWorkspace();
  document.querySelector("#download-brief-pdf").addEventListener("click", printTaskBrief);
  if (!task || (!canParticipate && !isLeadSession)) return;

  if (isLeadSession) {
    const urgencySelect = document.querySelector("#lead-task-urgency");
    const handlerSearch = document.querySelector("#lead-handler-search");
    const handlerResults = document.querySelector("#lead-handler-results");
    const collaboratorSearch = document.querySelector("#lead-collaborator-search");
    const collaboratorResults = document.querySelector("#lead-collaborator-results");
    const leadMessage = document.querySelector("#lead-control-message");
    const deleteDialog = document.querySelector("#delete-task-dialog");

    function saveLeadChange(action, summary, mutate) {
      try {
        persistTaskManagementChange(taskId, session, action, summary, mutate);
        handlerSearch.value = "";
        collaboratorSearch.value = "";
        handlerResults.replaceChildren();
        collaboratorResults.replaceChildren();
        refreshWorkspace();
        showMessage(leadMessage, summary, true);
      } catch (error) {
        showMessage(leadMessage, error.message || "The task management change could not be saved.", false);
      }
    }

    function refreshHandlerOptions() {
      const currentTask = readArray(TASKS_KEY, "tasks").find(item => item.id === taskId);
      const primaryId = currentTask && (currentTask.handlerId || currentTask.primaryHandlerId || currentTask.userId);
      renderMemberOptions(handlerSearch, handlerResults, getUsers(), new Set(), new Set(primaryId ? [primaryId] : []));
    }

    function refreshCollaboratorOptions() {
      const currentTask = readArray(TASKS_KEY, "tasks").find(item => item.id === taskId);
      if (!currentTask) return;
      const currentIds = new Set((Array.isArray(currentTask.collaborators) ? currentTask.collaborators : []).map(item =>
        typeof item === "string" ? item : item && (item.id || item.userId)
      ).filter(Boolean));
      const primaryId = currentTask.handlerId || currentTask.primaryHandlerId || currentTask.userId;
      renderMemberOptions(collaboratorSearch, collaboratorResults, getUsers(), new Set(primaryId ? [primaryId] : []), currentIds);
    }

    urgencySelect.addEventListener("change", () => {
      const urgency = urgencySelect.value;
      if (!["red", "yellow", "blue"].includes(urgency) || urgency === normalizeUrgency(task.urgency || task.priority || "blue")) return;
      const urgencyName = { red: "Critical (Red)", yellow: "High (Yellow)", blue: "Standard (Blue)" }[urgency];
      saveLeadChange("urgency_changed", `Changed urgency for "${taskTitle(task)}" to ${urgencyName}`, latestTask => {
        latestTask.urgency = urgency;
      });
    });

    handlerSearch.addEventListener("focus", refreshHandlerOptions);
    handlerSearch.addEventListener("input", refreshHandlerOptions);
    handlerResults.addEventListener("click", event => {
      const option = event.target.closest("button[data-user-id]");
      if (!option) return;
      const newHandler = getUsers().find(user => user.id === option.dataset.userId);
      if (!newHandler || isPrimaryTaskHandler(task, newHandler)) return;
      const oldName = task.handlerName || "Previous handler";
      saveLeadChange("handler_reassigned", `Reassigned "${taskTitle(task)}" from ${oldName} to ${newHandler.name}`, latestTask => {
        latestTask.handlerId = newHandler.id;
        latestTask.handlerName = newHandler.name;
        latestTask.handlerEmail = newHandler.email || "";
        latestTask.primaryHandlerId = newHandler.id;
        latestTask.primaryHandlerName = newHandler.name;
        latestTask.primaryHandlerEmail = newHandler.email || "";
        latestTask.collaborators = (Array.isArray(latestTask.collaborators) ? latestTask.collaborators : []).filter(item =>
          typeof item === "string" ? item !== newHandler.id : item && item.id !== newHandler.id && item.userId !== newHandler.id
        );
      });
    });

    collaboratorSearch.addEventListener("focus", refreshCollaboratorOptions);
    collaboratorSearch.addEventListener("input", refreshCollaboratorOptions);
    collaboratorResults.addEventListener("click", event => {
      const option = event.target.closest("button[data-user-id]");
      if (!option) return;
      const newCollaborator = getUsers().find(user => user.id === option.dataset.userId);
      if (!newCollaborator || isPrimaryTaskHandler(task, newCollaborator) || getTaskCollaborator(task, newCollaborator)) return;
      saveLeadChange("collaborator_added", `Added ${newCollaborator.name} as a collaborator on "${taskTitle(task)}"`, latestTask => {
        if (!Array.isArray(latestTask.collaborators)) latestTask.collaborators = [];
        latestTask.collaborators.push({
          id: newCollaborator.id,
          name: newCollaborator.name,
          email: newCollaborator.email || "",
          roleLabel: "Collaborator"
        });
      });
    });

    document.querySelector("#lead-collaborator-list").addEventListener("click", event => {
      const removeButton = event.target.closest("button[data-lead-remove-collaborator]");
      if (!removeButton) return;
      const collaboratorId = removeButton.dataset.leadRemoveCollaborator;
      const collaborator = getTaskCollaborator(task, { id: collaboratorId, email: "" });
      const collaboratorName = collaborator && typeof collaborator === "object" ? collaborator.name : "Team member";
      saveLeadChange("collaborator_removed", `Removed ${collaboratorName} from "${taskTitle(task)}"`, latestTask => {
        latestTask.collaborators = (Array.isArray(latestTask.collaborators) ? latestTask.collaborators : []).filter(item =>
          typeof item === "string" ? item !== collaboratorId : item && item.id !== collaboratorId && item.userId !== collaboratorId
        );
      });
    });

    document.querySelector("#lead-collaborator-list").addEventListener("change", event => {
      const roleInput = event.target.closest("input[data-collaborator-role]");
      if (!roleInput) return;
      const collaboratorId = roleInput.dataset.collaboratorRole;
      const nextRole = roleInput.value.trim() || "Collaborator";
      const collaborator = getTaskCollaborator(task, { id: collaboratorId, email: "" });
      if (!collaborator || typeof collaborator === "string" || collaborator.roleLabel === nextRole) return;
      const collaboratorName = collaborator.name || "Team member";
      saveLeadChange("collaborator_role_changed", `Changed ${collaboratorName}'s role to ${nextRole} on "${taskTitle(task)}"`, latestTask => {
        const target = getTaskCollaborator(latestTask, { id: collaboratorId, email: "" });
        if (target && typeof target === "object") target.roleLabel = nextRole;
      });
    });

    document.querySelector("#delete-task-open").addEventListener("click", () => {
      document.querySelector("#delete-task-name").textContent = taskTitle(task);
      deleteDialog.showModal();
    });
    document.querySelector("#cancel-delete-task").addEventListener("click", () => deleteDialog.close());
    document.querySelector("#confirm-delete-task").addEventListener("click", () => {
      try {
        deleteManagedTask(taskId, session);
        deleteDialog.close();
        window.location.assign("dashboard.html?deleted=1");
      } catch (error) {
        showMessage(leadMessage, error.message || "The task could not be deleted.", false);
      }
    });
    return;
  }

  const progressRange = document.querySelector("#progress-range");
  const progressNumber = document.querySelector("#progress-number");
  const customProgressValue = document.querySelector("#custom-progress-value");
  function syncProgress(value, source) {
    const progress = Math.min(100, Math.max(0, Number(value) || 0));
    progressRange.value = progress;
    progressNumber.value = progress;
    document.querySelector("#current-progress").textContent = `${progress}%`;
    if (source !== "custom") {
      const option = Array.from(customProgressValue.options).find(item => item.dataset.percent === String(progress));
      customProgressValue.value = option ? option.value : "";
    }
  }

  progressRange.addEventListener("input", () => syncProgress(progressRange.value, "range"));
  progressNumber.addEventListener("input", () => syncProgress(progressNumber.value, "number"));
  customProgressValue.addEventListener("change", () => {
    const option = customProgressValue.selectedOptions[0];
    if (option && option.dataset.percent !== undefined && option.dataset.percent !== "") {
      syncProgress(option.dataset.percent, "custom");
    }
  });

  document.querySelector("#progress-form").addEventListener("submit", event => {
    event.preventDefault();
    const rawProgress = progressNumber.value.trim();
    const progress = rawProgress ? Number(rawProgress) : NaN;
    if (!Number.isInteger(progress) || progress < 0 || progress > 100) {
      showMessage(document.querySelector("#workspace-message"), "Enter a whole-number progress value from 0 to 100.", false);
      return;
    }
    const selectedOption = customProgressValue.selectedOptions[0];
    const milestone = selectedOption && selectedOption.value !== "" ? selectedOption.dataset.label || selectedOption.textContent : "";
    saveChange(latestTask => {
      if (isTaskCompleted(latestTask)) throw new Error("Start a new cycle before changing progress on a completed task.");
      latestTask.progress = progress;
      latestTask.customProgressValue = milestone;
      latestTask.status = "In Progress";
      if (!Array.isArray(latestTask.progressHistory)) latestTask.progressHistory = [];
      if (!Array.isArray(latestTask.updates)) latestTask.updates = [];
      const timestamp = new Date().toISOString();
      latestTask.progressHistory.push({
        id: window.crypto.randomUUID(),
        cycleVersion: Math.max(1, Number(latestTask.cycleVersion) || 1),
        progress,
        customProgressValue: milestone,
        userId: session.id,
        userName: session.name,
        timestamp
      });
      latestTask.updates.push({
        id: window.crypto.randomUUID(),
        type: "progress",
        message: `Updated task progress to ${progress}%${milestone ? ` · ${milestone}` : ""}`,
        userId: session.id,
        userName: session.name,
        timestamp
      });
    }, "progress-update", latestTask => `updated progress on "${taskTitle(latestTask)}" to ${progress}%`);
  });

  document.querySelector("#note-form").addEventListener("submit", event => {
    event.preventDefault();
    const input = document.querySelector("#note-message");
    const note = input.value.trim();
    if (!note) {
      showMessage(document.querySelector("#workspace-message"), "Write a progress note before posting.", false);
      return;
    }
    if (saveChange(latestTask => {
      if (!Array.isArray(latestTask.updates)) latestTask.updates = [];
      latestTask.updates.push({
        id: window.crypto.randomUUID(),
        type: "note",
        message: note,
        userId: session.id,
        userName: session.name,
        timestamp: new Date().toISOString()
      });
    }, "progress-note", latestTask => `posted a progress note on "${taskTitle(latestTask)}"`)) input.value = "";
  });

  document.querySelector("#blocker-form").addEventListener("submit", event => {
    event.preventDefault();
    const input = document.querySelector("#blocker-message");
    const blockerText = input.value.trim();
    if (!blockerText) {
      showMessage(document.querySelector("#workspace-message"), "Describe the issue or blocker before reporting it.", false);
      return;
    }
    if (saveChange(latestTask => {
      if (!Array.isArray(latestTask.blockers)) latestTask.blockers = latestTask.blockers ? [latestTask.blockers] : [];
      if (!Array.isArray(latestTask.updates)) latestTask.updates = [];
      const timestamp = new Date().toISOString();
      latestTask.blockers.push({
        id: window.crypto.randomUUID(),
        message: blockerText,
        userId: session.id,
        userName: session.name,
        timestamp,
        active: true
      });
      latestTask.updates.push({
        id: window.crypto.randomUUID(),
        type: "blocker",
        message: blockerText,
        userId: session.id,
        userName: session.name,
        timestamp
      });
    }, "blocker-report", latestTask => `reported a blocker on "${taskTitle(latestTask)}"`)) input.value = "";
  });

  document.querySelector("#mark-completed").addEventListener("click", () => {
    if (!isPrimaryHandler) return;
    saveChange(latestTask => {
      if (!isPrimaryTaskHandler(latestTask, session)) throw new Error("Only the primary task handler can complete this task.");
      if (isTaskCompleted(latestTask)) throw new Error("This task is already completed.");
      const timestamp = new Date().toISOString();
      latestTask.status = "Completed";
      latestTask.progress = 100;
      latestTask.completedAt = timestamp;
      const scale = Array.isArray(latestTask.customProgressScale) ? latestTask.customProgressScale : [];
      const lastMilestone = scale[scale.length - 1];
      latestTask.customProgressValue = lastMilestone ? (typeof lastMilestone === "string" ? lastMilestone : lastMilestone.label) : "";
      if (!Array.isArray(latestTask.progressHistory)) latestTask.progressHistory = [];
      if (!Array.isArray(latestTask.updates)) latestTask.updates = [];
      latestTask.progressHistory.push({
        id: window.crypto.randomUUID(),
        cycleVersion: Math.max(1, Number(latestTask.cycleVersion) || 1),
        progress: 100,
        customProgressValue: latestTask.customProgressValue,
        completed: true,
        userId: session.id,
        userName: session.name,
        timestamp
      });
      latestTask.updates.push({
        id: window.crypto.randomUUID(),
        type: "completion",
        message: "Marked this task completed",
        userId: session.id,
        userName: session.name,
        timestamp
      });
    }, "task-completed", latestTask => `completed "${taskTitle(latestTask)}"`);
  });

  document.querySelector("#start-new-cycle").addEventListener("click", () => {
    if (!isPrimaryHandler) return;
    saveChange(latestTask => {
      if (!isPrimaryTaskHandler(latestTask, session)) throw new Error("Only the primary task handler can start another cycle.");
      if (!isTaskCompleted(latestTask)) throw new Error("Complete the current cycle before starting another.");
      const now = new Date().toISOString();
      if (!Array.isArray(latestTask.cycleHistory)) latestTask.cycleHistory = [];
      latestTask.cycleHistory.push({
        version: Math.max(1, Number(latestTask.cycleVersion) || 1),
        status: latestTask.status,
        progress: taskProgress(latestTask),
        assignedAt: latestTask.assignedAt,
        completedAt: latestTask.completedAt || now,
        progressHistory: Array.isArray(latestTask.progressHistory) ? latestTask.progressHistory : [],
        updates: Array.isArray(latestTask.updates) ? latestTask.updates : [],
        blockers: getActiveTaskBlockers(latestTask)
      });
      latestTask.cycleVersion = Math.max(1, Number(latestTask.cycleVersion) || 1) + 1;
      latestTask.status = "Assigned";
      latestTask.progress = 0;
      latestTask.assignedAt = now;
      latestTask.completedAt = null;
      latestTask.customProgressValue = "";
      latestTask.progressHistory = [];
      latestTask.updates = [];
      latestTask.blockers = [];
      latestTask.activeBlocker = "";
      latestTask.blocker = "";
    }, "task-cycle-started", latestTask => `started cycle v${latestTask.cycleVersion} of "${taskTitle(latestTask)}"`);
  });

  document.querySelector("#download-brief-pdf").addEventListener("click", printTaskBrief);
  window.addEventListener("storage", event => {
    if (![TASKS_KEY, ACTIVITY_KEY].includes(event.key)) return;
    try {
      refreshWorkspace();
    } catch (error) {
      showMessage(errorElement, error.message || "The task workspace could not be refreshed.", false);
    }
  });
}

function printTaskBrief() {
  document.body.classList.add("print-task-brief");
  window.addEventListener("afterprint", () => document.body.classList.remove("print-task-brief"), { once: true });
  window.print();
  window.setTimeout(() => document.body.classList.remove("print-task-brief"), 1000);
}

function initializeLeadLogin(session) {
  const dialog = document.querySelector("#team-lead-dialog");
  const openButton = document.querySelector("#team-lead-open");
  if (!dialog || !openButton) return;

  openButton.addEventListener("click", () => {
    document.querySelector("#lead-message").textContent = "";
    dialog.showModal();
  });

  const form = document.querySelector("#lead-login-form");
  const message = document.querySelector("#lead-message");
  form.addEventListener("submit", event => {
    event.preventDefault();
    message.classList.remove("success");
    message.textContent = "";
    if (!form.reportValidity()) return;

    const email = form.elements.email.value.trim().toLowerCase();
    const password = form.elements.password.value;
    const code = form.elements.code.value;
    if (email !== LEAD_ACCESS.email || password !== LEAD_ACCESS.password || code !== LEAD_ACCESS.code) {
      showMessage(message, "Those team lead credentials or secret code are not correct.", false);
      return;
    }

    try {
      const lead = { id: "prototype-team-lead", name: "Team Lead", email: LEAD_ACCESS.email, role: "team_lead" };
      startSession(lead, "team_lead");
      addActivity(lead, `opened the team lead dashboard (from ${session.name}'s session)`, "lead-login");
      window.location.assign("dashboard.html");
    } catch (error) {
      showMessage(message, error.message || "Team Lead access could not be opened.", false);
    }
  });
}

function renderMemberOptions(input, container, users, excludedIds, selectedIds) {
  const query = input.value.trim().toLowerCase();
  const matches = users.filter(user => {
    if (excludedIds.has(user.id) || selectedIds.has(user.id)) return false;
    return !query || `${user.name} ${user.email || ""}`.toLowerCase().includes(query);
  }).slice(0, 30);

  if (!matches.length) {
    container.innerHTML = `<p class="picker-empty">${users.length ? "No matching members." : "No registered members are available yet."}</p>`;
    return;
  }

  container.innerHTML = matches.map(user => `
    <button class="member-option" type="button" role="option" data-user-id="${escapeHtml(user.id)}">
      <span class="member-option-initial" aria-hidden="true">${escapeHtml(user.name.charAt(0).toUpperCase())}</span>
      <span class="member-option-copy">
        <strong>${escapeHtml(user.name)}</strong>
        <small>${escapeHtml(user.email || "Workspace guest")}</small>
      </span>
    </button>`).join("");
}

function initializeTaskCreation(session) {
  const dialog = document.querySelector("#create-task-dialog");
  const openButton = document.querySelector("#create-task-open");
  const form = document.querySelector("#create-task-form");
  const message = document.querySelector("#create-task-message");
  const editor = document.querySelector("#task-brief-editor");
  if (!dialog || !openButton || !form || session.role !== "team_lead") return;

  const primarySearch = document.querySelector("#primary-handler-search");
  const primaryResults = document.querySelector("#primary-handler-results");
  const primarySelected = document.querySelector("#primary-handler-selected");
  const collaboratorSearch = document.querySelector("#collaborator-search");
  const collaboratorResults = document.querySelector("#collaborator-results");
  const selectedCollaboratorsView = document.querySelector("#selected-collaborators");
  const collaboratorRoles = new Map();
  let teamMembers = [];
  let primaryHandler = null;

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

  openButton.addEventListener("click", () => {
    try {
      teamMembers = getUsers();
    } catch (error) {
      showMessage(message, error.message, false);
      return;
    }
    form.reset();
    editor.replaceChildren();
    primaryHandler = null;
    collaboratorRoles.clear();
    primarySearch.value = "";
    collaboratorSearch.value = "";
    primaryResults.replaceChildren();
    collaboratorResults.replaceChildren();
    message.textContent = "";
    message.classList.remove("success");
    renderPrimarySelection();
    renderCollaborators();
    dialog.showModal();
    document.querySelector("#task-name").focus();
  });

  document.querySelector("#cancel-create-task").addEventListener("click", () => dialog.close());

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
      const command = button.dataset.editorCommand;
      document.execCommand(command, false, button.dataset.editorValue || null);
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

  form.addEventListener("submit", event => {
    event.preventDefault();
    message.classList.remove("success");
    message.textContent = "";
    if (!form.reportValidity()) return;

    const title = document.querySelector("#task-name").value.trim();
    if (!title) {
      showMessage(message, "Enter a task name before creating the task.", false);
      document.querySelector("#task-name").focus();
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
    const task = {
      id: window.crypto.randomUUID(),
      title,
      urgency: document.querySelector("#task-urgency").value,
      status: "Assigned",
      progress: 0,
      customProgressScale,
      briefHtml: sanitizeRichText(editor.innerHTML),
      handlerId: primaryHandler.id,
      handlerName: primaryHandler.name,
      handlerEmail: primaryHandler.email || "",
      collaborators,
      cycleVersion: 1,
      cycleHistory: [],
      progressHistory: [],
      updates: [],
      blockers: [],
      auditHistory: [],
      assignedAt: now,
      createdAt: now,
      createdBy: { id: session.id, name: session.name },
      updatedAt: now
    };

    try {
      const tasks = readArray(TASKS_KEY, "tasks");
      tasks.push(task);
      const summary = `Created "${title}" for ${primaryHandler.name}`;
      const audit = createTaskAuditEntry(task, session, "created", summary);
      task.auditHistory.push(audit);
      const auditHistory = readArray(AUDIT_KEY, "task audit history");
      auditHistory.push(audit);
      const activity = readArray(ACTIVITY_KEY, "team activity");
      activity.push({
        id: window.crypto.randomUUID(),
        userId: session.id,
        userName: session.name,
        taskId: task.id,
        taskTitle: title,
        message: summary,
        type: "task-created",
        timestamp: audit.timestamp
      });
      writeStorageBatch([
        [TASKS_KEY, tasks],
        [AUDIT_KEY, auditHistory],
        [ACTIVITY_KEY, activity]
      ]);
      renderDashboard(session);
      dialog.close();
    } catch (error) {
      showMessage(message, error.message || "The task could not be saved. Please try again.", false);
    }
  });
}

initializeLogin();
initializeSignup();
initializeDashboard();
