const API = '';
let activeSender = null;
let currentTab = 'overview';

function timeAgo(dateStr) {
  if (!dateStr || dateStr === 'never') return 'never';
  const diffMs = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function formatDateTime(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
}

// Basic escape for text
function escapeHtml(str) { 
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); 
}

// Special escape for iframe srcdoc to prevent breaking HTML rendering
function escapeForIframe(html) {
  return String(html || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

function toggleSidebar() {
  const sidebar = document.getElementById('sidebar');
  const brandText = document.getElementById('sidebar-brand-text');
  const labels = document.querySelectorAll('.nav-label');
  
  if (sidebar.classList.contains('w-64')) {
    sidebar.classList.replace('w-64', 'w-16');
    if (brandText) brandText.classList.add('hidden');
    labels.forEach(l => l.classList.add('hidden'));
  } else {
    sidebar.classList.replace('w-16', 'w-64');
    if (brandText) brandText.classList.remove('hidden');
    labels.forEach(l => l.classList.remove('hidden'));
  }
}

function switchTab(tabName) {
  currentTab = tabName;
  ['overview', 'gmail', 'whatsapp', 'clients', 'tasks'].forEach(t => {
    const view = document.getElementById(`view-${t}`);
    const nav = document.getElementById(`nav-${t}`);
    if (view) view.classList.add('hidden');
    if (nav) nav.classList.remove('bg-white/10', 'text-white');
  });

  const activeView = document.getElementById(`view-${tabName}`);
  const activeNav = document.getElementById(`nav-${tabName}`);
  if (activeView) activeView.classList.remove('hidden');
  if (activeNav) activeNav.classList.add('bg-white/10', 'text-white');

  const titles = { overview: 'Dashboard Overview', gmail: 'Gmail Inbox', whatsapp: 'WhatsApp Chat', clients: 'Clients Directory', tasks: 'Tasks & Schedule' };
  document.getElementById('page-title').textContent = titles[tabName] || 'Dashboard';

  if (tabName === 'overview') refreshAll();
  if (tabName === 'gmail') loadConversations('gmail');
  if (tabName === 'whatsapp') loadConversations('whatsapp');
  if (tabName === 'clients') loadClients();
  if (tabName === 'tasks') loadTasks();
}

async function loadSummary() {
  try {
    const res = await fetch(`${API}/api/summary?t=${new Date().getTime()}`);
    const data = await res.json();
    document.getElementById('stat-clients').textContent = data.clients ?? 0;
    document.getElementById('stat-messages').textContent = data.totalMessages ?? 0;
    document.getElementById('stat-pending').textContent = data.pending ?? 0;
    document.getElementById('stat-meetings').textContent = data.upcomingMeetings ?? 0;
  } catch (err) { console.error(err); }
}

async function loadTasks() {
  try {
    const res = await fetch(`${API}/api/tasks?t=${new Date().getTime()}`);
    const tasks = await res.json();
    const html = tasks.length === 0 ? '<p class="text-xs text-appleGray">No pending tasks.</p>' : tasks.map(t => `
      <div class="p-3 bg-black/40 border border-white/5 rounded-xl flex items-center justify-between text-xs">
        <div><p class="font-medium text-white">${escapeHtml(t.task_type)} — ${escapeHtml(t.client_name || 'Client')}</p><p class="text-appleGray mt-0.5">${escapeHtml(t.description || 'No description')}</p></div>
        <span class="text-appleGray">${t.due_date ? new Date(t.due_date).toLocaleDateString() : '—'}</span>
      </div>`).join('');
    
    if (document.getElementById('tasks-list')) document.getElementById('tasks-list').innerHTML = html;
    if (document.getElementById('full-tasks-list')) document.getElementById('full-tasks-list').innerHTML = html;
  } catch (err) { console.error(err); }
}

async function loadMeetings() {
  try {
    const res = await fetch(`${API}/api/meetings?t=${new Date().getTime()}`);
    const meetings = await res.json();
    const container = document.getElementById('meetings-list');
    if (!container) return;
    container.innerHTML = meetings.length === 0 ? '<p class="text-xs text-appleGray">No upcoming meetings.</p>' : meetings.map(m => `
      <div class="p-3 bg-black/40 border border-white/5 rounded-xl flex items-center justify-between text-xs">
        <div><p class="font-medium text-white">${escapeHtml(m.client_name)}</p><p class="text-appleGray mt-0.5">${escapeHtml(m.client_email || '')}</p></div>
        <span class="text-appleBlue font-medium">${formatDateTime(m.ist_meeting_time)}</span>
      </div>`).join('');
  } catch (err) { console.error(err); }
}

async function loadClients() {
  try {
    const res = await fetch(`${API}/api/clients?t=${new Date().getTime()}`);
    const clients = await res.json();
    const container = document.getElementById('clients-table-body');
    if (!container) return;
    container.innerHTML = clients.length === 0 ? '<tr><td colspan="4" class="p-4 text-center text-appleGray">No clients found.</td></tr>' : clients.map(c => `
      <tr class="hover:bg-white/5 transition-all">
        <td class="p-4 font-medium text-white">${escapeHtml(c.name || 'Unknown')}</td>
        <td class="p-4 text-appleGray">${escapeHtml(c.phone || '—')}</td>
        <td class="p-4 text-appleGray">${escapeHtml(c.email || '—')}</td>
        <td class="p-4 text-appleGray">${timeAgo(c.created_at || c.last_contact)}</td>
      </tr>`).join('');
  } catch (err) { console.error(err); }
}

async function loadConversations(channel) {
  const containerId = channel === 'gmail' ? 'gmail-conversations-list' : 'whatsapp-conversations-list';
  const container = document.getElementById(containerId);
  if (!container) return;

  try {
    const res = await fetch(`${API}/api/conversations?channel=${channel}&t=${new Date().getTime()}`);
    const convs = await res.json();
    
    container.innerHTML = convs.length === 0 ? '<div class="p-4 text-center text-xs text-appleGray">No conversations</div>' : convs.map(conv => {
      const isSelected = activeSender === conv.sender_email;
      const icon = channel === 'gmail' ? '<i class="fa-solid fa-envelope text-blue-400"></i>' : '<i class="fa-brands fa-whatsapp text-emerald-400"></i>';
      return `
        <div onclick="selectConversation('${encodeURIComponent(conv.sender_email)}', '${escapeHtml(conv.sender_email)}', '${channel}')" class="p-3.5 hover:bg-white/5 cursor-pointer transition-all border-b border-white/5 ${isSelected ? 'bg-white/10' : ''}">
          <div class="flex items-center justify-between">
            <span class="text-xs font-semibold text-white truncate flex items-center space-x-2">
              ${icon}<span class="truncate">${escapeHtml(conv.sender_email)}</span>
            </span>
            <span class="text-[10px] text-appleGray">${timeAgo(conv.last_time)}</span>
          </div>
          <div class="flex items-center justify-between mt-1">
            <span class="text-[11px] text-appleGray truncate">${conv.total_msgs || 0} messages</span>
          </div>
        </div>
      `;
    }).join('');
  } catch (err) { console.error(err); }
}

async function selectConversation(encodedSender, displaySender, channel) {
  activeSender = decodeURIComponent(encodedSender);
  const headerId = channel === 'gmail' ? 'gmail-chat-header' : 'whatsapp-chat-header';
  const msgId = channel === 'gmail' ? 'gmail-chat-messages' : 'whatsapp-chat-messages';
  const replyBoxId = channel === 'gmail' ? 'gmail-reply-box' : 'whatsapp-reply-box';

  document.getElementById(headerId).innerHTML = `
    <div class="flex items-center space-x-3">
      <i class="fa-solid fa-user-circle text-xl ${channel === 'gmail' ? 'text-appleBlue' : 'text-emerald-400'}"></i>
      <div>
        <span class="text-white font-semibold text-xs">${displaySender}</span>
        <p class="text-[10px] text-appleGray">Thread with ${displaySender}</p>
      </div>
    </div>
  `;
  document.getElementById(replyBoxId).classList.remove('hidden');

  if (channel === 'gmail') {
    document.getElementById('email-to-input').value = activeSender;
    document.getElementById('email-subject-input').value = `Re: Conversation`;
  }

  const msgContainer = document.getElementById(msgId);
  msgContainer.innerHTML = '<div class="m-auto text-appleGray text-xs">Loading messages...</div>';

  try {
    const res = await fetch(`${API}/api/conversations/${encodedSender}?t=${new Date().getTime()}`);
    const messages = await res.json();

    msgContainer.innerHTML = messages.map(m => {
      const isOut = m.direction === 'outgoing' || m.sender_email === 'outgoing';
      
      // Checking multiple fields backend might have used to save the message
      const contentText = m.raw_text || m.body || m.snippet || m.message || m.text || '';
      const emailSubject = m.subject ? `<div class="font-semibold text-white text-sm mb-1">Subject: ${escapeHtml(m.subject)}</div>` : '';
      
      const isHtml = channel === 'gmail' && /<\/?[a-z][\s\S]*>/i.test(contentText);
      const senderDisplay = isOut ? 'You (Outgoing)' : (m.sender_email || displaySender);

      return `
        <div class="flex flex-col w-full ${isOut ? 'items-end' : 'items-start'}">
          <div class="max-w-[90%] px-4 py-3 rounded-2xl text-xs leading-relaxed break-words shadow-sm ${isOut ? (channel === 'gmail' ? 'bg-appleBlue text-white' : 'bg-emerald-600 text-white') : 'glass-panel text-slate-200 border border-white/10 w-full'}">
            <div class="flex items-center justify-between pb-2 mb-2 border-b border-white/10 text-[10px] opacity-80">
              <span>From: <strong>${escapeHtml(senderDisplay)}</strong></span>
              <span>${formatDateTime(m.message_ts)}</span>
            </div>
            ${emailSubject}
            ${isHtml && !isOut ? `<div class="bg-white text-black p-3 rounded-xl overflow-hidden mt-2"><iframe srcdoc="${escapeForIframe(contentText)}" class="w-full h-72 border-0" sandbox="allow-same-origin"></iframe></div>` : `<div class="whitespace-pre-wrap">${escapeHtml(contentText) || '<em class="text-white/50">No text content available</em>'}</div>`}
          </div>
        </div>
      `;
    }).join('');
    msgContainer.scrollTop = msgContainer.scrollHeight;
  } catch (err) { msgContainer.innerHTML = '<div class="m-auto text-appleGray text-xs">Failed to load messages.</div>'; }
}

async function sendGmailReply() {
  const text = document.getElementById('gmail-chat-input').value.trim();
  if (!text || !activeSender) return alert('Please enter a message.');

  const formData = new FormData();
  formData.append('to', document.getElementById('email-to-input').value || activeSender);
  formData.append('subject', document.getElementById('email-subject-input').value || 'Re: Conversation');
  
  // SENDING MESSAGE IN MULTIPLE KEYS SO BACKEND DOESN'T MISS IT
  formData.append('message', text);
  formData.append('body', text);
  formData.append('text', text);
  formData.append('raw_text', text);

  const fileInput = document.getElementById('email-file-input');
  if (fileInput && fileInput.files[0]) formData.append('attachments', fileInput.files[0]);

  try {
    const res = await fetch(`${API}/api/gmail/send`, { method: 'POST', body: formData });
    if (res.ok) {
      document.getElementById('gmail-chat-input').value = '';
      if(fileInput) fileInput.value = '';
      document.getElementById('selected-file-name').textContent = '';
      selectConversation(encodeURIComponent(activeSender), activeSender, 'gmail');
    } else { alert('Failed to send email.'); }
  } catch (err) { alert('Network error.'); }
}

async function sendWhatsAppReply() {
  const text = document.getElementById('whatsapp-chat-input').value.trim();
  if (!text || !activeSender) return alert('Please enter a message.');

  try {
    const res = await fetch(`${API}/api/whatsapp/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: activeSender, message: text })
    });
    if (res.ok) {
      document.getElementById('whatsapp-chat-input').value = '';
      selectConversation(encodeURIComponent(activeSender), activeSender, 'whatsapp');
    } else { alert('Failed to send WhatsApp.'); }
  } catch (err) { alert('Network error.'); }
}

function openComposeModal() { document.getElementById('compose-modal').classList.replace('hidden', 'flex'); }
function closeComposeModal() { document.getElementById('compose-modal').classList.replace('flex', 'hidden'); } // TYPO FIXED HERE

async function sendNewEmail() {
  const to = document.getElementById('compose-to').value.trim();
  const subject = document.getElementById('compose-subject').value.trim();
  const message = document.getElementById('compose-body').value.trim();
  
  if (!to || !message) return alert('Please enter recipient and message.');

  const formData = new FormData();
  formData.append('to', to);
  formData.append('subject', subject || 'New Message');
  
  // SENDING MESSAGE IN MULTIPLE KEYS SO BACKEND DOESN'T MISS IT
  formData.append('message', message);
  formData.append('body', message);
  formData.append('text', message);
  formData.append('raw_text', message);

  const fileInput = document.getElementById('compose-file-input');
  if (fileInput && fileInput.files[0]) formData.append('attachments', fileInput.files[0]);

  try {
    const res = await fetch(`${API}/api/gmail/send`, { method: 'POST', body: formData });
    if (res.ok) {
      alert('Email sent successfully!');
      closeComposeModal(); // TYPO FIXED HERE
      document.getElementById('compose-to').value = '';
      document.getElementById('compose-subject').value = '';
      document.getElementById('compose-body').value = '';
      loadConversations('gmail');
    } else { alert('Failed to send email.'); }
  } catch (err) { alert('Network error.'); }
}

function updateFileLabel(input) {
  if (input.files && input.files[0]) {
    document.getElementById('selected-file-name').textContent = input.files[0].name;
  }
}

function refreshAll() {
  loadSummary();
  loadTasks();
  loadMeetings();
}

refreshAll();
setInterval(refreshAll, 30000);
