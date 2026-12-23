const API = '';
let activeSender = null;
let activeGmailThread = null;
let activeZohoSender = null;
let zohoListVersion = 0;
let zohoSelectionVersion = 0;
let gmailSelectionVersion = 0;
let gmailResumeTimer = null;
let currentTab = 'overview';
let workspaceInfo = null;
const canManageTeam=()=>workspaceInfo?.role==='owner'&&workspaceInfo.legacy===false;
const canManageConnections=()=>['owner','admin'].includes(workspaceInfo?.role);
let gmailAutoSyncTimer = null;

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

function escapeHtml(str) { 
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); 
}

function escapeForIframe(html) {
  return String(html || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

function emailPreviewDocument(html) {
  const template = document.createElement('template');
  template.innerHTML = String(html || '');
  const doc = template.content;
  doc.querySelectorAll('script,iframe,object,embed,base,meta,link,form,video,audio,source,svg').forEach(el=>el.remove());
  doc.querySelectorAll('*').forEach(el=>{
    for (const attr of [...el.attributes]) {
      if (/^on/i.test(attr.name) || ['srcset','background','action','formaction'].includes(attr.name.toLowerCase())) el.removeAttribute(attr.name);
      if (attr.name.toLowerCase()==='src' && !/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(attr.value)) el.removeAttribute(attr.name);
      if (attr.name.toLowerCase()==='href') el.removeAttribute(attr.name);
    }
  });
  const policy = document.createElement('meta');
  policy.httpEquiv='Content-Security-Policy';
  policy.content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none';";
  return '<!doctype html><html><head>'+policy.outerHTML+'</head><body>'+template.innerHTML+'</body></html>';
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
  if (tabName==='access'&&!canManageTeam()) return;
  currentTab = tabName;
  if (gmailResumeTimer) { clearTimeout(gmailResumeTimer); gmailResumeTimer = null; }
  ['overview', 'gmail', 'zoho', 'whatsapp', 'clients', 'tasks', 'access'].forEach(t => {
    const view = document.getElementById(`view-${t}`);
    const nav = document.getElementById(`nav-${t}`);
    if (view) view.classList.add('hidden');
    if (nav) nav.classList.remove('bg-white/10', 'text-white');
  });

  const activeView = document.getElementById(`view-${tabName}`);
  const activeNav = document.getElementById(`nav-${tabName}`);
  if (activeView) activeView.classList.remove('hidden');
  if (activeNav) activeNav.classList.add('bg-white/10', 'text-white');

  const titles = { overview: 'Overview', gmail: 'Gmail Audit Log', zoho: 'Zoho Mail Inbox', whatsapp: 'WhatsApp Audit Log', clients: 'Clients Directory', tasks: 'Tasks & Schedule', access:'Access & Team' };
  document.getElementById('page-title').textContent = titles[tabName] || 'Dashboard';

  if (tabName === 'overview') refreshAll();
  if (gmailAutoSyncTimer) {
    clearInterval(gmailAutoSyncTimer);
    gmailAutoSyncTimer = null;
  }
  if (tabName === 'gmail') {
    loadConversations('gmail');
    loadGmailStatus();
    if (canManageConnections()) {
      syncGmail();
      gmailAutoSyncTimer = setInterval(() => {
        if (currentTab === 'gmail') syncGmail();
      }, 5 * 60 * 1000);
    }
  }
  if (tabName === 'zoho') loadZohoConversations();
  if (tabName === 'whatsapp') loadConversations('whatsapp');
  if (tabName === 'clients') loadClients();
  if (tabName === 'tasks') loadTasks();
  if (tabName === 'access') loadAccessPanel();
}

async function loadSummary() {
  try {
    const res = await fetch(`${API}/api/summary?t=${new Date().getTime()}`);
    if(!res.ok) throw Error('Summary unavailable');
    const data = await res.json();
    document.getElementById('stat-clients').textContent = data.clients ?? 0;
    document.getElementById('stat-messages').textContent = data.totalMessages ?? 0;
    document.getElementById('stat-pending').textContent = data.pending ?? 0;
    document.getElementById('stat-overdue').textContent = Number(data.overdue) > 0 ? Number(data.overdue) + ' overdue' : 'No overdue tasks';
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

async function loadRecentClients() {
  const target = document.getElementById('recent-clients');
  try {
    const res = await fetch('/api/clients',{cache:'no-store'});
    if (!res.ok) throw Error('Client activity unavailable');
    const clients = await res.json();
    if (!Array.isArray(clients)) throw Error('Invalid response');
    const recent = clients.filter(c => c.last_contact && Number.isFinite(Date.parse(c.last_contact))).sort((a,b)=>Date.parse(b.last_contact)-Date.parse(a.last_contact)).slice(0,6);
    target.innerHTML = recent.length ? recent.map(c => {
      const name=String(c.name || c.email || c.phone || 'Unknown client');
      const initials=name.trim().split(/\s+/).slice(0,2).map(part=>part.charAt(0).toUpperCase()).join('') || '?';
      const count=Number(c.message_count)||0;
      return `<div class="activity-row"><div class="activity-identity"><span class="activity-avatar" aria-hidden="true">${escapeHtml(initials)}</span><div class="min-w-0"><div class="activity-name" title="${escapeHtml(name)}">${escapeHtml(name)}</div><div class="activity-meta">${count} ${count===1?'message':'messages'}</div></div></div><time class="activity-time" datetime="${escapeHtml(c.last_contact)}" title="${escapeHtml(formatDateTime(c.last_contact))}">${escapeHtml(timeAgo(c.last_contact))}</time></div>`;
    }).join('') : '<div class="empty-line">No client communications recorded yet.</div>';
  } catch (_) {
    target.innerHTML='<div class="empty-line">Could not load client activity. Use Refresh to try again.</div>';
  }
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
        <td class="p-4 text-appleGray">${timeAgo(c.last_contact || c.created_at)}</td>
      </tr>`).join('');
  } catch (err) { console.error(err); }
}

async function syncGmail() {
  const button = document.getElementById('gmail-sync-button');
  const status = document.getElementById('gmail-sync-status');
  if (!button || !status || button.disabled) return;

  button.disabled = true;
  button.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1.5"></i> Syncing...';
  status.textContent = 'Connecting to Gmail...';
  status.className = 'text-[10px] text-appleGray';

  try {
    const res = await fetch(`${API}/api/sync/gmail`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Gmail sync failed.');

    status.textContent = data.errors
      ? `Imported ${data.imported || 0}; ${data.errors} account error(s)`
      : data.busy ? 'Another sync is running' : data.pending ? `Imported ${data.imported || 0}; more emails queued` : `Done — ${data.imported || 0} new email(s) imported`;
    status.className = data.errors
      ? 'text-[10px] text-amber-400'
      : 'text-[10px] text-emerald-400';

    await Promise.all([loadSummary(), loadConversations('gmail'), loadClients(), loadTasks(), loadGmailStatus(), loadRecentClients()]);
    if (activeGmailThread && currentTab === 'gmail') await selectGmailThread(activeGmailThread);
    if (data.pending && !data.errors && !data.busy && currentTab === 'gmail') {
      clearTimeout(gmailResumeTimer); gmailResumeTimer = setTimeout(syncGmail, 16000);
    }
  } catch (err) {
    status.textContent = err.message || 'Gmail sync failed.';
    status.className = 'text-[10px] text-red-400';
  } finally {
    button.disabled = false;
    button.innerHTML = '<i class="fa-solid fa-arrows-rotate mr-1.5"></i> Sync Gmail';
  }
}

async function loadConversations(channel) {
  if (channel === 'gmail') return loadGmailThreads();
  const containerId = channel === 'gmail' ? 'gmail-conversations-list' : 'whatsapp-conversations-list';
  const container = document.getElementById(containerId);
  if (!container) return;

  try {
    const res = await fetch(`${API}/api/conversations?channel=${channel}&t=${new Date().getTime()}`);
    const convs = await res.json();
    
    container.innerHTML = convs.length === 0 ? '<div class="p-4 text-center text-xs text-appleGray">No records found</div>' : convs.map(conv => {
      const isSelected = activeSender === conv.sender_email;
      const icon = channel === 'gmail' ? '<i class="fa-solid fa-envelope text-blue-400"></i>' : '<i class="fa-brands fa-whatsapp text-emerald-400"></i>';
      return `
        <div data-sender="${escapeHtml(conv.sender_email)}" class="p-3.5 hover:bg-white/5 cursor-pointer transition-all border-b border-white/5 ${isSelected ? 'bg-white/10' : ''}">
          <div class="flex items-center justify-between">
            <span class="text-xs font-semibold text-white truncate flex items-center space-x-2">
              ${icon}<span class="truncate">${escapeHtml(conv.sender_email)}</span>
            </span>
            <span class="text-[10px] text-appleGray">${timeAgo(conv.last_time)}</span>
          </div>
          <div class="flex items-center justify-between mt-1">
            <span class="text-[11px] text-appleGray truncate">${conv.total_msgs || 0} communications</span>
          </div>
        </div>
      `;
    }).join('');
    container.querySelectorAll('[data-sender]').forEach(el=>el.addEventListener('click',()=>selectConversation(encodeURIComponent(el.dataset.sender), escapeHtml(el.dataset.sender), channel)));
  } catch (err) { console.error(err); }
}

async function selectConversation(encodedSender, displaySender, channel) {
  activeSender = decodeURIComponent(encodedSender);
  const headerId = channel === 'gmail' ? 'gmail-chat-header' : 'whatsapp-chat-header';
  const msgId = channel === 'gmail' ? 'gmail-chat-messages' : 'whatsapp-chat-messages';
  const replyBoxId = channel === 'gmail' ? 'gmail-reply-box' : 'whatsapp-reply-box';

  document.getElementById(headerId).innerHTML = `
    <div class="flex items-center justify-between w-full">
      <div class="flex items-center space-x-3">
        <i class="fa-solid fa-user-circle text-xl ${channel === 'gmail' ? 'text-appleBlue' : 'text-emerald-400'}"></i>
        <div>
          <span class="text-white font-semibold text-xs">${displaySender}</span>
          <p class="text-[10px] text-appleGray">Audit Timeline Log</p>
        </div>
      </div>
      <span class="text-[10px] bg-white/10 px-2.5 py-1 rounded-full text-appleGray font-medium">🔒 Read-Only</span>
    </div>
  `;
  
  const replyBox = document.getElementById(replyBoxId);
  if (replyBox) replyBox.classList.add('hidden');

  const msgContainer = document.getElementById(msgId);
  msgContainer.innerHTML = '<div class="m-auto text-appleGray text-xs">Loading audit logs...</div>';

  try {
    const res = await fetch(`${API}/api/conversations/${encodedSender}?channel=${encodeURIComponent(channel)}&t=${new Date().getTime()}`);
    const messages = await res.json();

    messages.sort((a, b) => new Date(a.message_ts || 0) - new Date(b.message_ts || 0));

    msgContainer.innerHTML = messages.map(m => {
      const isOut = m.direction === 'outbound' || m.direction === 'outgoing' || m.sender_email === 'outgoing';
      const contentText = m.raw_text || m.body || m.snippet || m.message || m.text || '';
      const emailHtml = channel === 'gmail' ? (m.html_body || '') : '';
      
      // Show subject ONLY if channel is gmail
      const emailSubject = (channel === 'gmail' && m.subject) ? `<div class="font-semibold text-white text-sm mb-1">Subject: ${escapeHtml(m.subject)}</div>` : '';
      const senderDisplay = isOut ? 'You (Outgoing)' : (m.sender_email || displaySender);

      return `
        <div class="flex flex-col w-full ${isOut ? 'items-end' : 'items-start'} mb-3">
          <div class="max-w-[90%] px-4 py-3 rounded-2xl text-xs leading-relaxed break-words shadow-sm ${isOut ? (channel === 'gmail' ? 'bg-appleBlue text-white' : 'bg-emerald-600 text-white') : 'glass-panel text-slate-200 border border-white/10 w-full'}">
            <div class="flex items-center justify-between pb-2 mb-2 border-b border-white/10 text-[10px] opacity-80">
              <span>Source: <strong>${escapeHtml(senderDisplay)}</strong></span>
              <span>${formatDateTime(m.message_ts)}</span>
            </div>
            ${emailSubject}
            ${emailHtml && !isOut ? `<div class="bg-white rounded-xl overflow-hidden mt-2"><iframe title="Email content" loading="lazy" referrerpolicy="no-referrer" srcdoc="${escapeForIframe(emailPreviewDocument(emailHtml))}" class="w-full h-[520px] border-0 bg-white" sandbox=""></iframe></div>` : `<div class="whitespace-pre-wrap">${escapeHtml(contentText) || '<em class="text-white/50">No text content available</em>'}</div>`}
          </div>
        </div>
      `;
    }).join('');
    msgContainer.scrollTop = msgContainer.scrollHeight;
  } catch (err) { msgContainer.innerHTML = '<div class="m-auto text-appleGray text-xs">Failed to load timeline records.</div>'; }
}

// Local read-only inbox: only database records returned by the authenticated
// backend are displayed. Connecting Zoho is not a promise that import ran.
function zohoElement(tag, className, text) {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = String(text);
  return el;
}

function clearZohoSelection() {
  activeZohoSender = null;
  ++zohoSelectionVersion;
  document.getElementById('zoho-chat-header').textContent = 'Select a sender to view imported emails';
  document.getElementById('zoho-chat-messages').replaceChildren();
}

async function loadZohoConversations() {
  const version = ++zohoListVersion;
  const status = document.getElementById('zoho-inbox-status');
  const list = document.getElementById('zoho-conversations-list');
  try {
    const res = await fetch('/api/conversations?channel=zoho', {cache:'no-store'});
    if (!res.ok) throw Error('Unavailable');
    const rows = await res.json();
    if (!Array.isArray(rows)) throw Error('Invalid inbox response');
    if (version !== zohoListVersion) return;
    list.replaceChildren();
    if (!rows.length) {
      status.textContent = 'No imported Zoho emails yet.';
      list.append(zohoElement('p', 'p-4 text-xs text-appleGray',
        canManageConnections()
          ? 'Email import is pending or has not returned records. Check integration settings.'
          : 'Email import is pending or has not returned records. Contact your workspace administrator.'));
      clearZohoSelection();
      return;
    }
    status.textContent = rows.length >= 200 ? 'Latest 200 senders' : rows.length + ' imported sender' + (rows.length === 1 ? '' : 's');
    if (activeZohoSender && !rows.some(r => r.sender_email === activeZohoSender)) clearZohoSelection();
    for (const row of rows) {
      if (typeof row.sender_email !== 'string' || !row.sender_email) continue;
      const button = zohoElement('button', 'w-full text-left p-3.5 hover:bg-white/5 border-b border-white/5 flex flex-col gap-1');
      button.type = 'button';
      button.dataset.zohoSender = row.sender_email;
      button.classList.toggle('bg-white/10', row.sender_email === activeZohoSender);
      button.append(zohoElement('span', 'text-xs font-semibold truncate w-full', row.sender_email));
      button.append(zohoElement('span', 'text-[11px] text-appleGray', (Number(row.total_msgs)||0) + ' emails · ' + timeAgo(row.last_time)));
      button.addEventListener('click', () => selectZohoSender(row.sender_email));
      list.append(button);
    }
  } catch (_) {
    if (version !== zohoListVersion) return;
    status.textContent = 'Imported emails could not be loaded.';
    list.replaceChildren(zohoElement('p', 'p-4 text-xs text-appleGray', 'Use Refresh to try again.'));
    clearZohoSelection();
  }
}

async function selectZohoSender(sender) {
  const version = ++zohoSelectionVersion;
  activeZohoSender = sender;
  const header = document.getElementById('zoho-chat-header');
  const messages = document.getElementById('zoho-chat-messages');
  document.querySelectorAll('[data-zoho-sender]').forEach(el => el.classList.toggle('bg-white/10', el.dataset.zohoSender === sender));
  header.replaceChildren(
    zohoElement('div', 'font-semibold break-all', sender),
    zohoElement('p', 'mt-1 text-[10px] text-appleGray', 'Read-only imported emails · Latest 500 records'));
  messages.replaceChildren(zohoElement('p', 'text-xs text-appleGray', 'Loading imported emails…'));
  try {
    const res = await fetch('/api/conversations/' + encodeURIComponent(sender) + '?channel=zoho', {cache:'no-store'});
    if (!res.ok) throw Error('Unavailable');
    const rows = await res.json();
    if (!Array.isArray(rows)) throw Error('Invalid timeline response');
    if (version !== zohoSelectionVersion || activeZohoSender !== sender) return;
    messages.replaceChildren();
    if (!rows.length) {
      messages.append(zohoElement('p', 'text-xs text-appleGray', 'No imported emails for this sender.'));
      return;
    }
    for (const row of [...rows].reverse()) {
      const mail = zohoElement('article', 'glass-panel rounded-xl border border-white/10 p-4 space-y-2 text-xs break-words');
      mail.append(zohoElement('p', 'font-semibold', row.subject || '(No subject)'));
      mail.append(zohoElement('p', 'text-[11px] text-appleGray', (row.direction === 'outbound' ? 'Outgoing' : 'Incoming') + ' · ' + formatDateTime(row.message_ts)));
      // Do not render provider HTML or load external resources.
      mail.append(zohoElement('p', 'whitespace-pre-wrap break-words', row.raw_text || 'No plain text content available.'));
      messages.append(mail);
    }
    messages.scrollTop = messages.scrollHeight;
  } catch (_) {
    if (version !== zohoSelectionVersion || activeZohoSender !== sender) return;
    messages.replaceChildren(zohoElement('p', 'text-xs text-appleGray', 'Could not load imported emails.'));
  }
}

async function loadGmailStatus() {
  const el = document.getElementById('gmail-account-status');
  if (!el) return;
  try {
    const res = await fetch('/api/gmail/status');
    if (!res.ok) throw Error('Status unavailable');
    const accounts = await res.json();
    el.textContent = !accounts.length ? 'No mailbox connected' : accounts.map(a => a.email + ': ' + (a.sync_error || (a.status !== 'active' ? 'Reconnect needed' : a.busy ? 'Syncing' : (a.pending?'More emails queued · ':'') + 'Last sync ' + timeAgo(a.last_sync_at)))).join(' | ');
  } catch (_) {el.textContent = 'Mailbox status unavailable';}
}

async function loadGmailThreads() {
  const el = document.getElementById('gmail-conversations-list');
  try {
    const res=await fetch('/api/gmail/threads');
    if(!res.ok) throw Error('Threads unavailable');
    const threads=await res.json();
    el.replaceChildren();
    if(!threads.length) {el.textContent='No Gmail messages found';return;}
    for(const thread of threads) {
      const button=document.createElement('button');
      button.className='block text-left w-full p-3.5 border-b border-white/5 hover:bg-white/10';
      const title=document.createElement('div');title.className='text-xs font-semibold truncate text-white';title.textContent=thread.subject||'(No subject)';
      const detail=document.createElement('div');detail.className='text-[11px] text-appleGray truncate mt-1';detail.textContent=(thread.sender_email||'')+' · '+thread.total_msgs+' email(s) · '+timeAgo(thread.last_time);
      button.append(title,detail);button.addEventListener('click',()=>selectGmailThread(thread));el.append(button);
    }
  } catch (_) {el.textContent='Could not load Gmail threads.';}
}

async function selectGmailThread(thread) {
  activeGmailThread=thread;
  const selection=++gmailSelectionVersion;
  const head=document.getElementById('gmail-chat-header'), body=document.getElementById('gmail-chat-messages');
  head.textContent=thread.subject||'(No subject)';body.textContent='Loading thread...';
  try {
    const res=await fetch('/api/gmail/threads/'+encodeURIComponent(thread.thread_id)+'?account='+encodeURIComponent(thread.email_account_id??'legacy'));
    if(res.status===401) {window.location.assign('/login');return;}
    if(!res.ok) throw Error('Thread unavailable');
    const messages=await res.json();
    if(selection!==gmailSelectionVersion)return;
    body.replaceChildren();
    for(const m of messages) {
      const article=document.createElement('article');
      article.className='glass-panel rounded-xl p-4 text-xs text-slate-200 border border-white/10';
      const info=document.createElement('div');info.className='mb-3 pb-2 border-b border-white/10 text-appleGray';
      const out=m.direction==='outbound';const metadata=m.gmail_metadata||{};
      info.textContent=(out?'Sent':'Received')+' · '+(m.sender_email||'Unknown sender')+' · '+formatDateTime(m.message_ts)+(metadata.to?.length?' · To: '+metadata.to.join(', '):'');
      article.append(info);
      if(m.html_body) {
        const frame=document.createElement('iframe');frame.title='Email content (remote images blocked)';frame.className='w-full h-[520px] border-0 rounded-lg bg-white';
        frame.setAttribute('sandbox','');frame.referrerPolicy='no-referrer';frame.loading='lazy';try { frame.srcdoc=emailPreviewDocument(m.html_body);article.append(frame); }
        catch (_) {const text=document.createElement('div');text.className='whitespace-pre-wrap break-words';text.textContent=m.raw_text||'HTML preview unavailable';article.append(text);}
      } else {const text=document.createElement('div');text.className='whitespace-pre-wrap break-words';text.textContent=m.raw_text||'No text content available';article.append(text);}
      for(const [index,file] of (metadata.attachments||[]).entries()) {
        const link=document.createElement('a');link.className='block mt-3 text-blue-300 truncate';link.textContent='Attachment: '+file.filename+' ('+Math.ceil(file.size/1024)+' KB)';
        if(file.size<=3*1024*1024 && thread.email_account_id!=null){link.href='/api/gmail/messages/'+m.id+'/attachments/'+index;link.setAttribute('download','');}
        else link.textContent+=' — open in Gmail to download';
        article.append(link);
      }
      body.append(article);
    }
    body.scrollTop=body.scrollHeight;
  } catch (_) {if(selection===gmailSelectionVersion)body.textContent='Could not load Gmail thread.';}
}


async function initWorkspace(){
  try{
    const r=await fetch('/api/workspace',{cache:'no-store'});
    if(!r.ok)throw Error('Workspace unavailable');
    workspaceInfo=await r.json();
    const role=String(workspaceInfo.role||'member');
    const roleName=role.charAt(0).toUpperCase()+role.slice(1);
    document.getElementById('workspace-name').textContent=workspaceInfo.name||'Workspace';
    document.getElementById('workspace-role').textContent=roleName+(workspaceInfo.legacy?' · legacy':'');
    document.getElementById('role-label').textContent=roleName;
    document.getElementById('role-caption').textContent=canManageConnections()?'Administration':'Workspace access';
    if(canManageConnections()){
      document.getElementById('admin-nav-group').classList.remove('hidden');
      document.getElementById('overview-zoho-mcp')?.classList.remove('hidden');
      document.getElementById('zoho-inbox-settings')?.classList.remove('hidden');
    }else{
      document.getElementById('gmail-sync-button').classList.add('hidden');
      document.getElementById('overview-zoho-mcp')?.classList.add('hidden');
      document.getElementById('zoho-inbox-settings')?.classList.add('hidden');
    }
    if(canManageTeam()){
      document.getElementById('overview-access').classList.remove('hidden');
      loadAccessPanel();
    }else{
      document.getElementById('nav-access').classList.add('hidden');
    }
  }catch(_){
    document.getElementById('workspace-role').textContent='Session unavailable';
    document.getElementById('role-caption').textContent='Refresh or sign in again';
    document.getElementById('gmail-sync-button').classList.add('hidden');
      document.getElementById('overview-zoho-mcp')?.classList.add('hidden');
      document.getElementById('zoho-inbox-settings')?.classList.add('hidden');
  }
}
const accessElement=id=>document.getElementById(id);
const accessStatus=msg=>{accessElement('access-status').textContent=msg};
function accessRow(target,values){
  const row=document.createElement('tr');
  for(const value of values){const td=document.createElement('td');td.textContent=value;row.append(td)}
  target.append(row);return row;
}
async function loadAccessPanel(){
  if(!canManageTeam())return;
  const memberRows=accessElement('access-members'), inviteRows=accessElement('access-invitations');
  try{
    const r=await fetch('/api/workspace/team',{cache:'no-store'});
    if(!r.ok)throw Error();
    const d=await r.json();
    if(!Array.isArray(d.members)||!Array.isArray(d.invitations))throw Error();
    const active=d.invitations.filter(i=>!i.accepted_at&&Date.parse(i.expires_at)>Date.now());
    accessElement('overview-members').textContent=String(d.members.length);
    accessElement('overview-invitations').textContent=String(active.length);
    memberRows.replaceChildren();inviteRows.replaceChildren();
    if(!d.members.length)accessRow(memberRows,['No members','—']);
    for(const m of d.members)accessRow(memberRows,[m.email||'Unavailable',m.role]);
    if(!d.invitations.length)accessRow(inviteRows,['No invitations','—','—','—']);
    for(const i of d.invitations){
      const pending=!i.accepted_at&&Date.parse(i.expires_at)>Date.now();
      const tr=accessRow(inviteRows,[i.email,i.role,i.accepted_at?'Accepted':pending?'Prepared':'Expired / cancelled']);
      const td=document.createElement('td');
      if(pending){
        const b=document.createElement('button');b.className='action-button';b.textContent='Cancel';
        b.addEventListener('click',async()=>{
          if(!confirm('Cancel this prepared invitation?'))return;
          b.disabled=true;
          try{
            const response=await fetch('/api/workspace/team/invitations/'+encodeURIComponent(i.id)+'/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
            if(!response.ok)throw Error();
            accessElement('access-code-container').classList.add('hidden');accessElement('access-code').value='';
            accessStatus('Invitation cancelled.');await loadAccessPanel();
          }catch(_){accessStatus('Could not cancel the invitation.');b.disabled=false;}
        });td.append(b);
      }else{td.textContent='—';}
      tr.append(td);
    }
  }catch(_){
    memberRows.replaceChildren();inviteRows.replaceChildren();
    accessRow(memberRows,['Unable to load members','—']);accessRow(inviteRows,['Unable to load invitations','—','—','—']);
    accessElement('overview-members').textContent='—';accessElement('overview-invitations').textContent='—';
  }
}
accessElement('access-invite').addEventListener('submit',async e=>{
  e.preventDefault();if(!canManageTeam())return;
  const b=e.currentTarget.querySelector('button[type=submit]');
  b.disabled=true;accessElement('access-code-container').classList.add('hidden');accessElement('access-code').value='';
  try{
    const r=await fetch('/api/workspace/team/invitations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:accessElement('access-email').value,role:accessElement('access-role').value})});
    if(!r.ok){accessStatus(r.status===409?'An active invitation or member already exists.':'Could not prepare invitation.');return;}
    const data=await r.json();
    accessElement('access-code').value=data.code;
    accessElement('access-code-container').classList.remove('hidden');accessElement('access-email').value='';
    accessStatus('Invitation prepared. Access remains disabled.');await loadAccessPanel();
  }catch(_){accessStatus('Could not prepare invitation.');}
  finally{b.disabled=false;}
});
accessElement('access-copy').addEventListener('click',async()=>{
  try{await navigator.clipboard.writeText(accessElement('access-code').value);accessStatus('Reference copied.');}
  catch(_){accessElement('access-code').select();accessStatus('Select and copy the reference.');}
});

function refreshAll() {
  loadSummary();
  loadTasks();
  loadMeetings();
  if(currentTab==='overview')loadRecentClients();
  if(currentTab==='zoho')loadZohoConversations();
  if(currentTab==='access'&&canManageTeam())loadAccessPanel();
}

document.getElementById('overview-date').textContent = new Date().toLocaleDateString('en-IN',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'Asia/Kolkata'});
initWorkspace();
refreshAll();
setInterval(refreshAll, 30000);
