const API = '';

function timeAgo(dateStr) {
  if (!dateStr) return 'never';
  const diffMs = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function formatDate(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatDateTime(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

async function loadSummary() {
  try {
    const res = await fetch(`${API}/api/summary`);
    const data = await res.json();
    document.getElementById('statPending').textContent = data.pending;
    document.getElementById('statOverdue').textContent = data.overdue;
    document.getElementById('statMeetings').textContent = data.upcomingMeetings;
    document.getElementById('statClients').textContent = data.clients;
    document.getElementById('lastSync').textContent = `last synced ${timeAgo(data.lastSync)}`;
  } catch (err) {
    document.getElementById('lastSync').textContent = 'sync status unavailable';
  }
}

async function loadTasks() {
  const container = document.getElementById('tasksList');
  try {
    const res = await fetch(`${API}/api/tasks`);
    const tasks = await res.json();

    if (tasks.length === 0) {
      container.innerHTML = '<p class="empty">Nothing pending — the brain is quiet.</p>';
      return;
    }

    container.innerHTML = tasks.map((t) => {
      const isOverdue = t.status === 'overdue' || new Date(t.due_date) < new Date().setHours(0,0,0,0);
      return `
        <div class="row" data-task-id="${t.id}">
          <span class="row-marker ${isOverdue ? 'overdue' : ''}"></span>
          <div class="row-main">
            <p class="row-title">${escapeHtml(t.task_type)} — ${escapeHtml(t.client_name)}</p>
            <p class="row-sub">${escapeHtml(t.description || 'No description')}</p>
          </div>
          <span class="row-due ${isOverdue ? 'overdue' : ''}">${formatDate(t.due_date)}</span>
          <button class="row-action" data-done="${t.id}">Done</button>
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-done]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-done');
        btn.disabled = true;
        btn.textContent = '...';
        try {
          await fetch(`${API}/api/tasks/${id}/done`, { method: 'POST' });
          loadTasks();
          loadSummary();
        } catch {
          btn.disabled = false;
          btn.textContent = 'Done';
        }
      });
    });
  } catch (err) {
    container.innerHTML = '<p class="empty">Could not load tasks. Check the server/database connection.</p>';
  }
}

async function loadMeetings() {
  const container = document.getElementById('meetingsList');
  try {
    const res = await fetch(`${API}/api/meetings`);
    const meetings = await res.json();

    if (meetings.length === 0) {
      container.innerHTML = '<p class="empty">No meetings detected yet.</p>';
      return;
    }

    container.innerHTML = meetings.map((m) => `
      <div class="row">
        <span class="row-marker meeting"></span>
        <div class="row-main">
          <p class="row-title">${escapeHtml(m.client_name)}</p>
          <p class="row-sub">${escapeHtml(m.client_email || '')}</p>
        </div>
        <span class="row-due">${formatDateTime(m.meeting_datetime)}</span>
      </div>
    `).join('');
  } catch (err) {
    container.innerHTML = '<p class="empty">Could not load meetings.</p>';
  }
}

async function loadClients() {
  const container = document.getElementById('clientsList');
  try {
    const res = await fetch(`${API}/api/clients`);
    const clients = await res.json();

    if (clients.length === 0) {
      container.innerHTML = '<p class="empty">No clients yet — run a sync first.</p>';
      return;
    }

    container.innerHTML = clients.map((c) => `
      <div class="client-row">
        <p class="client-name">${escapeHtml(c.name)}</p>
        <div class="client-meta">
          <span>${c.message_count} msgs</span>
          <span>${c.open_tasks} open</span>
          <span>${timeAgo(c.last_contact)}</span>
        </div>
      </div>
    `).join('');
  } catch (err) {
    container.innerHTML = '<p class="empty">Could not load clients.</p>';
  }
}

function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function refreshAll() {
  loadSummary();
  loadTasks();
  loadMeetings();
  loadClients();
}

refreshAll();
setInterval(refreshAll, 30000); // auto-refresh every 30s
