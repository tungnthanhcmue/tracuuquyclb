/* ==========================================================================
 * HỆ THỐNG THU QUỸ CÂU LẠC BỘ & THU TIỀN LIÊN HOAN (V1.0 DIRECT TURBO)
 * Cách 1: Dán link Web App (.../exec) vào DEFAULT_GAS_API_URL ở dòng 6 bên dưới (hoặc trong config.js).
 * Cách 2: Đăng nhập Admin -> vào Tab 6 Cài đặt -> Mục 0 để dán link & xuất tệp app.js.
 * ========================================================================== */
const DEFAULT_GAS_API_URL = '';

const TOKEN_KEY = 'CLB_FUND_SESSION_V10';
const SNAPSHOT_CACHE_KEY = 'CLB_FUND_SNAPSHOT_V10';
const ADMIN_GAS_URL_KEY = 'CLB_ADMIN_BOUND_GAS_URL_V10';

const FUND_NAMES = {
  QUY_CLB: 'Quỹ Câu Lạc Bộ',
  LIEN_HOAN: 'Tiền Liên Hoan'
};

const ROLE_NAMES = {
  admin: 'Admin / Chủ nhiệm',
  thu_quy: 'Thủ quỹ',
  truong_nhom: 'Trưởng nhóm',
  cong_tac_vien: 'Cộng tác viên thu'
};

const SETTING_KEYS = [
  'TEN_CLB', 'GIA_QUY_CLB', 'GIA_LIEN_HOAN',
  'QUYEN_BAM_THANH_TOAN', 'DS_USER_BAM_THANH_TOAN',
  'LINK_THANH_TOAN', 'TIEU_DE_MAIL_THANH_TOAN', 'NOI_DUNG_MAIL_THANH_TOAN',
  'BANKOPENAPI_ENABLED', 'BANKOPENAPI_BASE_URL', 'BANKOPENAPI_BANK_ACCOUNT_ID',
  'NGAN_HANG_BIN', 'NGAN_HANG_TEN', 'NGAN_HANG_STK', 'NGAN_HANG_CHU_TK'
];

function safeStorageGet(k) {
  try { return localStorage.getItem(k) || ''; } catch (e) { return ''; }
}
function safeStorageSet(k, v) {
  try { localStorage.setItem(k, v); } catch (e) {}
}
function safeStorageRemove(k) {
  try { localStorage.removeItem(k); } catch (e) {}
  try { sessionStorage.removeItem(k); } catch (e) {}
}

let STATE = {
  token: safeStorageGet(TOKEN_KEY),
  todayStr: '',
  user: null,
  settings: {},
  clubs: [],
  selectedClub: 'ALL',
  groups: [],
  members: [],
  campaigns: [],
  receipts: [],
  paymentHistory: [],
  users: [],
  securityAuditLogs: [],
  bankOpenApiMeta: {},
  webAppUrl: '',
  webhookUrl: '',
  mailQuota: 0
};

let _CLUB_MAP = new Map();
let _GROUP_MAP = new Map();
let _MEMBER_MAP = new Map();
let _CAMPAIGN_MAP = new Map();
let _ACTIVE_TAB_ID = 'tabCampaigns';
const _DIRTY_TABS = new Set();
const _DEBOUNCE_TIMERS = {};
let SELECTED_PENDING_RECEIPT_IDS = new Set();
let _confirmResolver = null;
let _qrPollTimer = null;

function isGasEnv() {
  return typeof google !== 'undefined' && google && google.script && google.script.run;
}

function isDirectGasExecUrl(u) {
  const s = String(u || '').trim();
  if (!s) return false;
  return s.startsWith('https://script.google.com/macros/s/') && (s.includes('/exec') || s.includes('/dev'));
}

function getEffectiveGasApiUrl() {
  const saved = safeStorageGet(ADMIN_GAS_URL_KEY).trim();
  if (isDirectGasExecUrl(saved)) return saved.split('?')[0];
  if (window.CLUB_CONFIG && isDirectGasExecUrl(window.CLUB_CONFIG.GAS_API_URL)) {
    return String(window.CLUB_CONFIG.GAS_API_URL).trim().split('?')[0];
  }
  if (isDirectGasExecUrl(DEFAULT_GAS_API_URL)) {
    return String(DEFAULT_GAS_API_URL).trim().split('?')[0];
  }
  return '';
}

window.__EXPORT_SELF_APP_JS__ = async function(newExecUrl) {
  try {
    const r = await fetch('./app.js?bust=' + Date.now(), { cache: 'no-store' });
    let src = await r.text();
    src = src.replace(/const\s+DEFAULT_GAS_API_URL\s*=\s*'[^']*'\s*;/, `const DEFAULT_GAS_API_URL = '${newExecUrl}';`);
    const blob = new Blob([src], { type: 'application/javascript;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'app.js';
    a.click();
    showToast('Đã tải xuống tệp app.js nhúng sẵn Link API!');
  } catch (e) {
    copyTextValue(`const DEFAULT_GAS_API_URL = '${newExecUrl}';`, 'DEFAULT_GAS_API_URL');
  }
};

function getInitialUrlQueryParams() {
  if (window.__GAS_BOOT_PARAMS__ && (window.__GAS_BOOT_PARAMS__.pay || window.__GAS_BOOT_PARAMS__.q)) {
    return window.__GAS_BOOT_PARAMS__;
  }
  try {
    const sp = new URLSearchParams(window.location.search || '');
    return { pay: sp.get('pay') || sp.get('maPhieu') || '', q: sp.get('q') || sp.get('maTV') || '' };
  } catch (e) {
    return { pay: '', q: '' };
  }
}

function bootApp() {
  const bootParams = getInitialUrlQueryParams();
  if ((bootParams.pay || bootParams.q) && window.location && window.location.protocol.startsWith('http')) {
    const portalBase = getStudentPortalBaseUrl();
    if (portalBase && !portalBase.endsWith(window.location.pathname)) {
      window.location.replace(portalBase + (window.location.search || ''));
      return;
    }
  }
  if (STATE.token) {
    refreshAllData(true);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootApp);
} else {
  bootApp();
}

/* ================= KẾT NỐI API ================= */

async function apiCall(action, payload = {}) {
  if (isGasEnv()) {
    return new Promise((resolve, reject) => {
      google.script.run
        .withSuccessHandler(res => resolve(res))
        .withFailureHandler(err => reject(err))
        .callApi({ action, payload, token: STATE.token });
    });
  }

  const activeGasUrl = getEffectiveGasApiUrl();
  if (!activeGasUrl) {
    if (action === 'loginPassword') {
      const em = String((payload && payload.email) || '').trim().toLowerCase();
      if (em.indexOf('admin') === -1) {
        return { ok: false, message: 'Chưa gắn link API Google Apps Script. Hãy đăng nhập email Admin để gắn link tại Tab 6 -> Mục 0 (hoặc dán vào config.js).' };
      }
      const adminUser = { email: em, hoTen: 'Admin (Cấu hình kết nối API)', vaiTro: 'admin', canConfirmPayment: true };
      return {
        ok: true,
        token: 'BOOTSTRAP_ADMIN_LOCAL',
        user: adminUser,
        bootstrapNeedsApiUrl: true,
        initialData: {
          ok: true,
          todayStr: isoToVn(todayIso()),
          user: adminUser,
          settings: { TEN_CLB: 'CÂU LẠC BỘ', GIA_QUY_CLB: '50000', GIA_LIEN_HOAN: '150000', QUYEN_BAM_THANH_TOAN: 'admin,thu_quy', NGAN_HANG_BIN: '970403' },
          groups: [], members: [], campaigns: [], receipts: [], paymentHistory: [], users: [adminUser], securityAuditLogs: [], mailQuota: 0
        }
      };
    }
    return { ok: false, message: 'Vui lòng gắn link Web App (/exec) tại Tab 6 -> Mục 0 hoặc tệp config.js.' };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 45000) : null;
  try {
    const resp = await fetch(activeGasUrl, {
      method: 'POST',
      mode: 'cors',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, payload, token: STATE.token }),
      signal: controller ? controller.signal : undefined
    });
    if (timer) clearTimeout(timer);
    const rawText = await resp.text();
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (parseErr) {
      throw new Error('Google Apps Script chưa trả về JSON. Hãy kiểm tra bản triển khai Web App đã chọn "Ai có quyền truy cập: Bất kỳ ai (Anyone)".');
    }
    return parsed;
  } catch (err) {
    if (timer) clearTimeout(timer);
    if (err && err.name === 'AbortError') {
      throw new Error('Kết nối tới Google Apps Script quá thời gian chờ (45 giây).');
    }
    throw err;
  }
}

/* ================= TIỆN ÍCH CHUNG ================= */

function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => { el.style.display = 'none'; }, 3800);
}

function openConfirmModal(msg) {
  document.getElementById('confirmModalMsg').textContent = msg;
  document.getElementById('confirmModal').classList.add('show');
  return new Promise(resolve => { _confirmResolver = resolve; });
}

function resolveConfirmModal(ok) {
  document.getElementById('confirmModal').classList.remove('show');
  if (_confirmResolver) {
    const fn = _confirmResolver;
    _confirmResolver = null;
    fn(ok);
  }
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('show');
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"'`]/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;'
  }[c]));
}

function formatMoney(n) {
  return Math.round(Number(n) || 0).toLocaleString('vi-VN') + ' đ';
}

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isoToVn(iso) {
  if (!iso) return '';
  const parts = String(iso).trim().split('-');
  if (parts.length !== 3) return iso;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function stripAccentsClient(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function fundBadgeHtml(loaiQuy) {
  if (loaiQuy === 'LIEN_HOAN') {
    return '<span class="badge badge-party">🎉 Tiền Liên Hoan</span>';
  }
  return '<span class="badge badge-club">💼 Quỹ CLB</span>';
}

function clubNameByCode(maCLB) {
  const c = _CLUB_MAP.get(maCLB);
  return c ? c.tenCLB : (maCLB || '-');
}

function clubPillHtml(maCLB) {
  const c = _CLUB_MAP.get(maCLB);
  const label = c ? c.tenCLB : (maCLB || 'CLB');
  return `<span class="club-pill">${esc(label)}</span>`;
}

function groupNameByCode(maNhom, maCLB) {
  if (maCLB) {
    const gScoped = _GROUP_MAP.get(maCLB + '::' + maNhom);
    if (gScoped) return gScoped.tenNhom;
  }
  const g = _GROUP_MAP.get(maNhom);
  return g ? g.tenNhom : (maNhom || '-');
}

function getScopedItems(list) {
  const arr = list || [];
  if (!STATE.selectedClub || STATE.selectedClub === 'ALL') return arr;
  return arr.filter(x => x.maCLB === STATE.selectedClub);
}

function getDefaultActiveClubCode() {
  if (STATE.selectedClub && STATE.selectedClub !== 'ALL') return STATE.selectedClub;
  const active = (STATE.clubs || []).find(c => c.trangThai === 'HOAT_DONG');
  return active ? active.maCLB : ((STATE.clubs && STATE.clubs[0]) ? STATE.clubs[0].maCLB : '');
}

function getStudentPortalBaseUrl() {
  const configured = String((STATE.settings && STATE.settings.LINK_THANH_TOAN) || '').trim();
  if (configured && !configured.includes('script.google.com')) return configured;
  const cfg = (window.CLUB_CONFIG && window.CLUB_CONFIG.STUDENT_PORTAL_URL) ? String(window.CLUB_CONFIG.STUDENT_PORTAL_URL).trim() : '';
  if (cfg) return cfg;
  return '';
}

function copyStudentPortalLink(maCLB) {
  const base = getStudentPortalBaseUrl();
  if (!base) return showToast('Chưa xác định được link cổng tra cứu sinh viên. Hãy cấu hình trong Tab 6.');
  const targetClub = maCLB || (STATE.selectedClub !== 'ALL' ? STATE.selectedClub : '');
  const sep = base.includes('?') ? '&' : '?';
  const url = targetClub ? `${base}${sep}clb=${encodeURIComponent(targetClub)}` : base;
  copyTextValue(url, targetClub ? `link tra cứu SV của ${clubNameByCode(targetClub)}` : 'link cổng tra cứu sinh viên');
}

function onGlobalClubChange() {
  const sel = document.getElementById('globalClubSelect');
  STATE.selectedClub = sel ? (sel.value || 'ALL') : 'ALL';
  rebuildDropdownsAndDatalists();
  markAllTabsDirty();
  renderTabIfDirty(_ACTIVE_TAB_ID || 'tabCampaigns');
}

function rebuildFastIndexes() {
  _CLUB_MAP = new Map();
  (STATE.clubs || []).forEach(c => _CLUB_MAP.set(c.maCLB, c));
  _GROUP_MAP = new Map();
  (STATE.groups || []).forEach(g => {
    _GROUP_MAP.set(g.maCLB + '::' + g.maNhom, g);
    if (!_GROUP_MAP.has(g.maNhom)) _GROUP_MAP.set(g.maNhom, g);
  });
  _MEMBER_MAP = new Map();
  (STATE.members || []).forEach(m => {
    _MEMBER_MAP.set(m.maCLB + '::' + String(m.maTV || '').toUpperCase(), m);
    if (!_MEMBER_MAP.has(String(m.maTV || '').toUpperCase())) {
      _MEMBER_MAP.set(String(m.maTV || '').toUpperCase(), m);
    }
  });
  _CAMPAIGN_MAP = new Map();
  (STATE.campaigns || []).forEach(c => _CAMPAIGN_MAP.set(c.maDot, c));
}

function debouncedRender(kind) {
  if (_DEBOUNCE_TIMERS[kind]) clearTimeout(_DEBOUNCE_TIMERS[kind]);
  _DEBOUNCE_TIMERS[kind] = setTimeout(() => {
    if (kind === 'receipts') renderReceiptsTable();
    else if (kind === 'members') renderMembersTable();
    else if (kind === 'payHist') renderPaymentHistory();
  }, 120);
}

/* ================= ĐĂNG NHẬP & KHỞI TẠO DỮ LIỆU ================= */

function switchLoginPortalView() {
  // Đã tách cổng tra cứu sinh viên sang trang tra-cuu.html độc lập để tăng bảo mật.
}

function switchLoginMode(mode) {
  document.getElementById('tabModePass').classList.toggle('active', mode === 'pass');
  document.getElementById('tabModeOtp').classList.toggle('active', mode === 'otp');
  document.getElementById('passGroup').classList.toggle('hidden', mode !== 'pass');
  document.getElementById('otpGroup').classList.toggle('hidden', mode !== 'otp');
}

async function doLoginPassword() {
  const email = document.getElementById('loginEmail').value.trim();
  const password = document.getElementById('loginPass').value.trim();
  if (!email || !password) return showToast('Vui lòng nhập Email và Mật khẩu.');
  const btn = document.getElementById('btnLoginPass');
  if (btn) { btn.disabled = true; btn.textContent = 'Đang đăng nhập...'; }
  try {
    const res = await apiCall('loginPassword', { email, password });
    if (!res.ok) return showToast(res.message);
    STATE.token = res.token;
    safeStorageSet(TOKEN_KEY, res.token);
    if (res.initialData && res.initialData.ok) {
      applyInitialDataPayload(res.initialData, true);
      if (res.bootstrapNeedsApiUrl) {
        switchTab('tabSettings');
        showToast('Đăng nhập Admin thành công! Dán link Web App (/exec) vào Mục 0 để kết nối Google Sheets.');
      }
    } else {
      await refreshAllData(true);
    }
  } catch (err) {
    showToast('Lỗi đăng nhập: ' + (err.message || err));
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Đăng nhập'; }
  }
}

async function doRequestOtp() {
  const email = document.getElementById('loginEmail').value.trim();
  if (!email) return showToast('Nhập Email để nhận mã OTP.');
  const btn = document.getElementById('btnSendOtp');
  if (btn) btn.disabled = true;
  try {
    const res = await apiCall('requestOtp', { email });
    showToast(res.message);
  } catch (err) {
    showToast('Lỗi gửi OTP: ' + (err.message || err));
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function doVerifyOtp() {
  const email = document.getElementById('loginEmail').value.trim();
  const otp = document.getElementById('loginOtp').value.trim();
  if (!email || !otp) return showToast('Nhập đủ Email và mã OTP.');
  try {
    const res = await apiCall('verifyOtp', { email, otp });
    if (!res.ok) return showToast(res.message);
    STATE.token = res.token;
    safeStorageSet(TOKEN_KEY, res.token);
    if (res.initialData && res.initialData.ok) {
      applyInitialDataPayload(res.initialData, true);
    } else {
      await refreshAllData(true);
    }
  } catch (err) {
    showToast('Lỗi xác thực OTP: ' + (err.message || err));
  }
}

async function logout(skipServerCall = false) {
  const oldTok = STATE.token;
  safeStorageRemove(TOKEN_KEY);
  try { sessionStorage.removeItem(SNAPSHOT_CACHE_KEY); } catch (e) {}
  document.getElementById('mainApp').classList.add('hidden');
  document.getElementById('loginScreen').classList.remove('hidden');
  if (oldTok && !skipServerCall && oldTok !== 'BOOTSTRAP_ADMIN_LOCAL') {
    try { await apiCall('logoutSession', {}); } catch (e) {}
  }
  STATE.token = '';
  STATE.user = null;
}

async function refreshAllData(silent = false) {
  if (silent) {
    try {
      const cached = sessionStorage.getItem(SNAPSHOT_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && parsed.user) applyInitialDataPayload(parsed, false);
      }
    } catch (e) {}
  } else {
    showToast('Đang đồng bộ dữ liệu...');
  }
  try {
    const res = await apiCall('getInitialData');
    if (!res.ok) {
      logout(true);
      if (!silent) showToast(res.message);
      return;
    }
    applyInitialDataPayload(res, true);
    if (!silent) showToast('Đã cập nhật dữ liệu mới nhất!');
  } catch (err) {
    if (!silent) showToast('Lỗi kết nối: ' + (err.message || err));
  }
}

function applyInitialDataPayload(res, saveCache = true) {
  STATE.todayStr = res.todayStr || isoToVn(todayIso());
  STATE.user = res.user || STATE.user;
  STATE.settings = res.settings || {};
  STATE.clubs = res.clubs || [];
  if (STATE.selectedClub !== 'ALL' && !STATE.clubs.some(c => c.maCLB === STATE.selectedClub)) {
    STATE.selectedClub = STATE.clubs.length === 1 ? STATE.clubs[0].maCLB : 'ALL';
  }
  STATE.groups = res.groups || [];
  STATE.members = res.members || [];
  STATE.campaigns = res.campaigns || [];
  STATE.receipts = res.receipts || [];
  STATE.paymentHistory = res.paymentHistory || [];
  STATE.users = res.users || [];
  STATE.securityAuditLogs = res.securityAuditLogs || [];
  STATE.bankOpenApiMeta = res.bankOpenApiMeta || {};
  STATE.webAppUrl = res.webAppUrl || '';
  STATE.webhookUrl = res.webhookUrl || '';
  STATE.mailQuota = res.mailQuota || 0;

  rebuildFastIndexes();

  document.getElementById('loginScreen').classList.add('hidden');
  document.getElementById('mainApp').classList.remove('hidden');

  applyRoleUI();
  rebuildDropdownsAndDatalists();
  onCampaignFundTypeChange();

  markAllTabsDirty();
  renderTabIfDirty(_ACTIVE_TAB_ID || 'tabCampaigns');

  if (saveCache) {
    try {
      sessionStorage.setItem(SNAPSHOT_CACHE_KEY, JSON.stringify({
        todayStr: STATE.todayStr, user: STATE.user, settings: STATE.settings,
        clubs: STATE.clubs, groups: STATE.groups, members: STATE.members, campaigns: STATE.campaigns,
        receipts: STATE.receipts, paymentHistory: STATE.paymentHistory,
        users: STATE.users, securityAuditLogs: STATE.securityAuditLogs,
        bankOpenApiMeta: STATE.bankOpenApiMeta, webhookUrl: STATE.webhookUrl, mailQuota: STATE.mailQuota
      }));
    } catch (e) {}
  }
}

function markAllTabsDirty() {
  ['tabCampaigns', 'tabReceipts', 'tabStats', 'tabMembers', 'tabPaymentHistory', 'tabSettings'].forEach(t => _DIRTY_TABS.add(t));
}

function switchTab(tabId) {
  _ACTIVE_TAB_ID = tabId;
  document.querySelectorAll('.tab-pane').forEach(el => el.classList.add('hidden'));
  const target = document.getElementById(tabId);
  if (target) target.classList.remove('hidden');
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
  renderTabIfDirty(tabId);
}

function renderTabIfDirty(tabId) {
  if (!_DIRTY_TABS.has(tabId)) return;
  _DIRTY_TABS.delete(tabId);
  if (tabId === 'tabCampaigns') {
    renderQuickFundOverview();
    renderCampaignGroupPicker();
    renderCampaignsTable();
  } else if (tabId === 'tabReceipts') {
    renderReceiptsTable();
  } else if (tabId === 'tabStats') {
    renderStatsTab();
  } else if (tabId === 'tabMembers') {
    renderClubsTable();
    renderGroupsTable();
    renderMembersTable();
  } else if (tabId === 'tabPaymentHistory') {
    renderPaymentHistory();
  } else if (tabId === 'tabSettings') {
    populateSettingsForm();
    renderUsers();
    renderSecurityCenterPanel();
    updateAdminApiCardUi();
  }
}

function canCurrentUserConfirmPayment() {
  if (!STATE.user) return false;
  const role = String(STATE.user.vaiTro || '').toLowerCase();
  if (role === 'admin' || STATE.user.canConfirmPayment === true) return true;
  const rolesRaw = String((STATE.settings && STATE.settings.QUYEN_BAM_THANH_TOAN) || 'admin,thu_quy').toLowerCase();
  if (rolesRaw.split(/[,;\s]+/).includes(role)) return true;
  const emailsRaw = String((STATE.settings && STATE.settings.DS_USER_BAM_THANH_TOAN) || '').toLowerCase();
  if (emailsRaw && emailsRaw.split(/[,;\s\n]+/).includes(String(STATE.user.email || '').toLowerCase())) return true;
  return false;
}

function applyRoleUI() {
  const role = STATE.user.vaiTro;
  const clubName = (STATE.settings && STATE.settings.TEN_CLB) ? STATE.settings.TEN_CLB : 'CÂU LẠC BỘ';
  document.getElementById('uiClubNameHeader').textContent = clubName + ' — QUỸ CLB & TIỀN LIÊN HOAN';
  document.getElementById('uiUserName').textContent = STATE.user.hoTen;
  document.getElementById('uiUserEmail').textContent = STATE.user.email;
  document.getElementById('uiUserRole').textContent = ROLE_NAMES[role] || role;
  document.getElementById('uiMailQuota').textContent = STATE.mailQuota;
  document.getElementById('uiTodayBadge').textContent = 'Hôm nay: ' + STATE.todayStr;

  const isAdmin = role === 'admin';
  const canCreateCamp = ['admin', 'thu_quy', 'truong_nhom'].includes(role);
  const canPay = canCurrentUserConfirmPayment();
  const canSendMail = ['admin', 'thu_quy'].includes(role);

  document.getElementById('navSettings').classList.toggle('hidden', !isAdmin);
  const btnQuickClub = document.getElementById('btnQuickNewClub');
  if (btnQuickClub) btnQuickClub.classList.toggle('hidden', !isAdmin);
  const btnAddClub4 = document.getElementById('btnAddClubTab4');
  if (btnAddClub4) btnAddClub4.classList.toggle('hidden', !isAdmin);
  document.getElementById('createCampaignCard').classList.toggle('hidden', !canCreateCamp);
  document.getElementById('btnBatchConfirmPay').classList.toggle('hidden', !canPay);
  document.getElementById('lblRecMarkPaidNow').classList.toggle('hidden', !canPay);
  document.getElementById('btnBatchSendPayMail').classList.toggle('hidden', !canSendMail);
}

function populateGroupSelectForClub(selectId, maCLB, keepValue) {
  const sel = document.getElementById(selectId);
  if (!sel) return;
  const prev = keepValue || sel.value;
  const activeGroups = (STATE.groups || []).filter(g => g.trangThai === 'HOAT_DONG' && (!maCLB || maCLB === 'ALL' || g.maCLB === maCLB));
  sel.innerHTML = activeGroups.map(g =>
    `<option value="${esc(g.maNhom)}" ${g.maNhom === prev ? 'selected' : ''}>${esc(g.tenNhom)} (${esc(g.maNhom)})</option>`
  ).join('') || '<option value="">-- Chưa có nhóm trong CLB này --</option>';
}

function rebuildDropdownsAndDatalists() {
  const clubs = STATE.clubs || [];
  const activeClubs = clubs.filter(c => c.trangThai === 'HOAT_DONG');
  const clubOpts = (activeClubs.length ? activeClubs : clubs).map(c =>
    `<option value="${esc(c.maCLB)}">${esc(c.tenCLB)} (${esc(c.maCLB)})</option>`
  ).join('') || '<option value="">-- Chưa có CLB --</option>';

  const globalSel = document.getElementById('globalClubSelect');
  if (globalSel) {
    globalSel.innerHTML = (clubs.length > 1 ? '<option value="ALL">-- Tất cả Câu lạc bộ (' + clubs.length + ') --</option>' : '') +
      clubs.map(c => `<option value="${esc(c.maCLB)}" ${c.maCLB === STATE.selectedClub ? 'selected' : ''}>${esc(c.tenCLB)} (${esc(c.maCLB)})</option>`).join('');
    if (clubs.length === 1) STATE.selectedClub = clubs[0].maCLB;
  }

  ['campMaCLB', 'recMaCLB', 'grpMaCLB', 'memberImportClub'].forEach(id => {
    const sel = document.getElementById(id);
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = clubOpts;
    const preferred = (STATE.selectedClub !== 'ALL' && clubs.some(c => c.maCLB === STATE.selectedClub))
      ? STATE.selectedClub
      : (clubs.some(c => c.maCLB === prev) ? prev : getDefaultActiveClubCode());
    if (preferred) sel.value = preferred;
  });

  const scopedMembers = getScopedItems(STATE.members);
  const dl = document.getElementById('dlMembers');
  if (dl) {
    dl.innerHTML = scopedMembers.map(m =>
      `<option value="${esc(m.maTV)}">${esc(m.hoTen)} — ${esc(clubNameByCode(m.maCLB))} / ${esc(groupNameByCode(m.maNhom, m.maCLB))}</option>`
    ).join('');
  }

  const recClub = document.getElementById('recMaCLB')?.value || getDefaultActiveClubCode();
  populateGroupSelectForClub('recNhom', recClub);

  const scopedGroups = getScopedItems(STATE.groups);
  const uniqueGroupCodes = [];
  const seenG = new Set();
  scopedGroups.forEach(g => {
    if (!seenG.has(g.maNhom)) { seenG.add(g.maNhom); uniqueGroupCodes.push(g); }
  });
  ['filterRecGroup', 'filterMemGroup'].forEach(id => {
    const sel = document.getElementById(id);
    if (!sel) return;
    const prev = sel.value || 'ALL';
    sel.innerHTML = '<option value="ALL">-- Mọi nhóm --</option>' +
      uniqueGroupCodes.map(g => `<option value="${esc(g.maNhom)}" ${g.maNhom === prev ? 'selected' : ''}>${esc(g.tenNhom)}</option>`).join('');
  });

  const scopedCampaigns = getScopedItems(STATE.campaigns);
  const recClubCamps = (STATE.campaigns || []).filter(c => !recClub || c.maCLB === recClub);
  const recDot = document.getElementById('recDotThu');
  if (recDot) {
    recDot.innerHTML = '<option value="">-- Không thuộc đợt (Thu lẻ) --</option>' +
      recClubCamps.map(c =>
        `<option value="${esc(c.maDot)}">[${c.loaiQuy === 'LIEN_HOAN' ? 'Liên hoan' : 'Quỹ CLB'}] ${esc(c.tenDot)} (${esc(c.maDot)})</option>`
      ).join('');
  }

  ['filterRecCampaign', 'filterStatsGroupCampaign'].forEach(id => {
    const sel = document.getElementById(id);
    if (!sel) return;
    const prev = sel.value || 'ALL';
    const allLabel = id === 'filterStatsGroupCampaign' ? '-- Tổng hợp tất cả các đợt --' : '-- Mọi đợt thu --';
    sel.innerHTML = `<option value="ALL">${allLabel}</option>` +
      scopedCampaigns.map(c =>
        `<option value="${esc(c.maDot)}" ${c.maDot === prev ? 'selected' : ''}>[${esc(clubNameByCode(c.maCLB))}] ${esc(c.tenDot)}</option>`
      ).join('');
  });
}

function onCampaignClubChange() {
  renderCampaignGroupPicker();
}

function onReceiptClubChange() {
  const maCLB = document.getElementById('recMaCLB')?.value || '';
  populateGroupSelectForClub('recNhom', maCLB);
  const recDot = document.getElementById('recDotThu');
  if (recDot) {
    const camps = (STATE.campaigns || []).filter(c => !maCLB || c.maCLB === maCLB);
    recDot.innerHTML = '<option value="">-- Không thuộc đợt (Thu lẻ) --</option>' +
      camps.map(c => `<option value="${esc(c.maDot)}">[${c.loaiQuy === 'LIEN_HOAN' ? 'Liên hoan' : 'Quỹ CLB'}] ${esc(c.tenDot)} (${esc(c.maDot)})</option>`).join('');
  }
}


/* ================= TÍNH TOÁN THỐNG KÊ TỪNG LOẠI QUỸ ================= */

function computeFundSummary(receiptsList, campaignsList) {
  const initBucket = () => ({ paid: 0, pending: 0, total: 0, paidCount: 0, pendingCount: 0, totalCount: 0, campaignsCount: 0 });
  const res = {
    QUY_CLB: initBucket(),
    LIEN_HOAN: initBucket(),
    ALL: initBucket()
  };

  (campaignsList || []).forEach(c => {
    const k = c.loaiQuy === 'LIEN_HOAN' ? 'LIEN_HOAN' : 'QUY_CLB';
    res[k].campaignsCount++;
    res.ALL.campaignsCount++;
  });

  (receiptsList || []).forEach(r => {
    const k = r.loaiQuy === 'LIEN_HOAN' ? 'LIEN_HOAN' : 'QUY_CLB';
    const amt = Number(r.soTien) || 0;
    const isPaid = r.trangThai === 'DA_THANH_TOAN';
    [res[k], res.ALL].forEach(b => {
      b.total += amt;
      b.totalCount++;
      if (isPaid) {
        b.paid += amt;
        b.paidCount++;
      } else {
        b.pending += amt;
        b.pendingCount++;
      }
    });
  });
  return res;
}

function buildFundHeroCardsHtml(summary) {
  const pct = (paid, total) => total > 0 ? Math.round((paid / total) * 100) : 0;
  const pAll = pct(summary.ALL.paid, summary.ALL.total);
  const pClub = pct(summary.QUY_CLB.paid, summary.QUY_CLB.total);
  const pParty = pct(summary.LIEN_HOAN.paid, summary.LIEN_HOAN.total);

  return `
    <div class="fund-card total">
      <div class="fund-card-head">
        <span class="fund-card-title" style="color:var(--success);">💰 TỔNG THỰC THU TOÀN CLB</span>
        <span class="badge badge-paid">${pAll}% hoàn thành</span>
      </div>
      <div class="fund-card-amount" style="color:var(--success);">${formatMoney(summary.ALL.paid)}</div>
      <div class="fund-card-meta">
        <span>Dự thu: <strong>${formatMoney(summary.ALL.total)}</strong></span>
        <span>Còn thiếu: <strong style="color:var(--danger);">${formatMoney(summary.ALL.pending)}</strong></span>
        <span>Đã đóng: <strong>${summary.ALL.paidCount}/${summary.ALL.totalCount}</strong> phiếu</span>
      </div>
      <div class="progress-track"><div class="progress-fill success" style="width:${pAll}%;"></div></div>
    </div>

    <div class="fund-card club">
      <div class="fund-card-head">
        <span class="fund-card-title" style="color:var(--club);">💼 QUỸ CÂU LẠC BỘ</span>
        <span class="badge badge-club">${summary.QUY_CLB.campaignsCount} đợt • ${pClub}%</span>
      </div>
      <div class="fund-card-amount" style="color:var(--club);">${formatMoney(summary.QUY_CLB.paid)}</div>
      <div class="fund-card-meta">
        <span>Dự thu: <strong>${formatMoney(summary.QUY_CLB.total)}</strong></span>
        <span>Còn thiếu: <strong style="color:var(--danger);">${formatMoney(summary.QUY_CLB.pending)}</strong></span>
        <span>Phiếu: <strong>${summary.QUY_CLB.paidCount}/${summary.QUY_CLB.totalCount}</strong></span>
      </div>
      <div class="progress-track"><div class="progress-fill club" style="width:${pClub}%;"></div></div>
    </div>

    <div class="fund-card party">
      <div class="fund-card-head">
        <span class="fund-card-title" style="color:var(--party);">🎉 TIỀN LIÊN HOAN</span>
        <span class="badge badge-party">${summary.LIEN_HOAN.campaignsCount} đợt • ${pParty}%</span>
      </div>
      <div class="fund-card-amount" style="color:var(--party);">${formatMoney(summary.LIEN_HOAN.paid)}</div>
      <div class="fund-card-meta">
        <span>Dự thu: <strong>${formatMoney(summary.LIEN_HOAN.total)}</strong></span>
        <span>Còn thiếu: <strong style="color:var(--danger);">${formatMoney(summary.LIEN_HOAN.pending)}</strong></span>
        <span>Phiếu: <strong>${summary.LIEN_HOAN.paidCount}/${summary.LIEN_HOAN.totalCount}</strong></span>
      </div>
      <div class="progress-track"><div class="progress-fill party" style="width:${pParty}%;"></div></div>
    </div>
  `;
}

/* ================= TAB 1: ĐỢT THU MỚI & TÍCH CHỌN TỪNG NHÓM ================= */

function renderQuickFundOverview() {
  const el = document.getElementById('quickFundOverviewGrid');
  if (!el) return;
  const summary = computeFundSummary(getScopedItems(STATE.receipts), getScopedItems(STATE.campaigns));
  el.innerHTML = buildFundHeroCardsHtml(summary);
}

function onCampaignFundTypeChange() {
  const loai = document.getElementById('campLoaiQuy').value;
  const defaultPrice = loai === 'LIEN_HOAN'
    ? Number(STATE.settings.GIA_LIEN_HOAN || 150000)
    : Number(STATE.settings.GIA_QUY_CLB || 50000);
  document.getElementById('campSoTien').value = defaultPrice;
  renderCampaignMemberAmounts();
  updateCampaignGroupEstimate();
}

function getActiveMemberCountByGroup(maCLB) {
  const counts = {};
  (STATE.members || []).forEach(m => {
    if (m.trangThai !== 'DANG_HOAT_DONG') return;
    if (maCLB && m.maCLB !== maCLB) return;
    counts[m.maNhom] = (counts[m.maNhom] || 0) + 1;
    counts[m.maCLB + '::' + m.maNhom] = (counts[m.maCLB + '::' + m.maNhom] || 0) + 1;
  });
  return counts;
}

function renderCampaignGroupPicker() {
  const grid = document.getElementById('campGroupPickerGrid');
  if (!grid) return;
  const maCLB = document.getElementById('campMaCLB')?.value || getDefaultActiveClubCode();
  const activeGroups = (STATE.groups || []).filter(g => g.trangThai === 'HOAT_DONG' && (!maCLB || g.maCLB === maCLB));
  const counts = getActiveMemberCountByGroup(maCLB);

  if (!activeGroups.length) {
    grid.innerHTML = '<div style="font-size:12.5px;color:var(--muted);">CLB này chưa có nhóm nào. Hãy sang Tab 4 để thêm nhóm cho CLB.</div>';
    updateCampaignGroupEstimate();
    return;
  }

  grid.innerHTML = activeGroups.map(g => {
    const cnt = counts[g.maNhom] || 0;
    return `
      <label class="group-check-card checked" data-group-card="${esc(g.maNhom)}">
        <input type="checkbox" class="camp-group-chk" value="${esc(g.maNhom)}" checked onchange="onCampGroupCheckToggle(this)">
        <div>
          <div class="group-check-name">${esc(g.tenNhom)}</div>
          <div class="group-check-sub">Mã: <strong>${esc(g.maNhom)}</strong> • ${cnt} thành viên</div>
        </div>
      </label>
    `;
  }).join('');
  renderCampaignMemberAmounts();
  updateCampaignGroupEstimate();
}

let CAMP_CUSTOM_AMOUNTS = {};
let GEN_MODAL_CUSTOM_AMOUNTS = {};

function onCampGroupCheckToggle(cb) {
  const card = cb.closest('.group-check-card');
  if (card) card.classList.toggle('checked', cb.checked);
  renderCampaignMemberAmounts();
  updateCampaignGroupEstimate();
}

function toggleAllCampGroups(checked) {
  document.querySelectorAll('.camp-group-chk').forEach(cb => {
    cb.checked = Boolean(checked);
    const card = cb.closest('.group-check-card');
    if (card) card.classList.toggle('checked', cb.checked);
  });
  renderCampaignMemberAmounts();
  updateCampaignGroupEstimate();
}

function getSelectedCampActiveMembers() {
  const maCLB = document.getElementById('campMaCLB')?.value || getDefaultActiveClubCode();
  const checkedGroups = new Set(Array.from(document.querySelectorAll('.camp-group-chk:checked')).map(cb => cb.value));
  return (STATE.members || []).filter(m =>
    m.trangThai === 'DANG_HOAT_DONG' &&
    (!maCLB || m.maCLB === maCLB) &&
    checkedGroups.has(m.maNhom)
  );
}

function renderCampaignMemberAmounts() {
  const tbody = document.getElementById('campMemberAmountsList');
  if (!tbody) return;
  const unitPrice = Math.max(0, Number(document.getElementById('campSoTien')?.value || 0));
  const q = (document.getElementById('campMemberAmountFilter')?.value || '').trim().toLowerCase();
  const activeMembers = getSelectedCampActiveMembers();

  const customCnt = activeMembers.filter(m => {
    const key = (m.maTV || '').toUpperCase();
    return CAMP_CUSTOM_AMOUNTS[key] !== undefined && CAMP_CUSTOM_AMOUNTS[key] !== unitPrice;
  }).length;
  const badge = document.getElementById('campCustomAmtBadge');
  if (badge) {
    badge.textContent = customCnt > 0 ? `Đã tùy chỉnh ${customCnt} TV` : 'Đang dùng mức mặc định';
    badge.className = customCnt > 0 ? 'badge badge-party' : 'badge badge-group';
  }

  const filtered = activeMembers.filter(m => {
    if (!q) return true;
    const hay = `${m.maTV} ${m.hoTen} ${m.maNhom} ${groupNameByCode(m.maNhom, m.maCLB)}`.toLowerCase();
    return hay.includes(q);
  });

  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;color:var(--muted);padding:12px;">Không có thành viên nào thuộc các nhóm đã chọn.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map(m => {
    const key = (m.maTV || '').toUpperCase();
    const val = CAMP_CUSTOM_AMOUNTS[key] !== undefined ? CAMP_CUSTOM_AMOUNTS[key] : unitPrice;
    const isCustom = CAMP_CUSTOM_AMOUNTS[key] !== undefined && CAMP_CUSTOM_AMOUNTS[key] !== unitPrice;
    return `
      <tr style="${isCustom ? 'background:#fffbeb;' : ''}">
        <td><strong>${esc(m.maTV)}</strong></td>
        <td>${esc(m.hoTen)}</td>
        <td><span class="badge badge-group">${esc(groupNameByCode(m.maNhom, m.maCLB))}</span></td>
        <td>
          <input type="number" class="form-control" min="0" step="1000" value="${val}"
            style="padding:5px 8px;font-weight:${isCustom ? '700' : '500'};border-color:${isCustom ? '#d97706' : ''};"
            oninput="onCampMemberAmountInput('${esc(key)}', this.value)">
        </td>
      </tr>
    `;
  }).join('');
}

function onCampMemberAmountInput(maTVKey, rawVal) {
  const unitPrice = Math.max(0, Number(document.getElementById('campSoTien')?.value || 0));
  const val = Math.max(0, Math.round(Number(rawVal) || 0));
  if (val > 0 && val !== unitPrice) {
    CAMP_CUSTOM_AMOUNTS[maTVKey] = val;
  } else {
    delete CAMP_CUSTOM_AMOUNTS[maTVKey];
  }
  const activeMembers = getSelectedCampActiveMembers();
  const customCnt = activeMembers.filter(m => {
    const k = (m.maTV || '').toUpperCase();
    return CAMP_CUSTOM_AMOUNTS[k] !== undefined && CAMP_CUSTOM_AMOUNTS[k] !== unitPrice;
  }).length;
  const badge = document.getElementById('campCustomAmtBadge');
  if (badge) {
    badge.textContent = customCnt > 0 ? `Đã tùy chỉnh ${customCnt} TV` : 'Đang dùng mức mặc định';
    badge.className = customCnt > 0 ? 'badge badge-party' : 'badge badge-group';
  }
  updateCampaignGroupEstimate();
}

function resetCampCustomAmounts() {
  CAMP_CUSTOM_AMOUNTS = {};
  renderCampaignMemberAmounts();
  updateCampaignGroupEstimate();
}

function updateCampaignGroupEstimate() {
  const unitPrice = Math.max(0, Number(document.getElementById('campSoTien')?.value || 0));
  const grpCount = document.querySelectorAll('.camp-group-chk:checked').length;
  const activeMembers = getSelectedCampActiveMembers();
  let totalEst = 0;
  let customCnt = 0;
  activeMembers.forEach(m => {
    const key = (m.maTV || '').toUpperCase();
    const amt = CAMP_CUSTOM_AMOUNTS[key] !== undefined ? CAMP_CUSTOM_AMOUNTS[key] : unitPrice;
    if (CAMP_CUSTOM_AMOUNTS[key] !== undefined && CAMP_CUSTOM_AMOUNTS[key] !== unitPrice) customCnt++;
    totalEst += amt;
  });
  const el = document.getElementById('campEstimateSummary');
  if (el) {
    el.innerHTML = `Đã tích chọn: <strong>${grpCount}</strong> nhóm • <strong>${activeMembers.length}</strong> thành viên đang hoạt động${customCnt ? ` (<strong>${customCnt}</strong> mức thu riêng)` : ''} • Dự thu: <strong style="color:var(--success);">${formatMoney(totalEst)}</strong>`;
  }
}

function resetCampaignForm() {
  document.getElementById('campTenDot').value = '';
  document.getElementById('campHanDong').value = '';
  document.getElementById('campMoTa').value = '';
  document.getElementById('campAutoGenReceipts').checked = true;
  const autoMailEl = document.getElementById('campAutoSendEmail');
  if (autoMailEl) autoMailEl.checked = true;
  CAMP_CUSTOM_AMOUNTS = {};
  onCampaignFundTypeChange();
  toggleAllCampGroups(true);
}

async function submitCreateCampaign() {
  const maCLB = document.getElementById('campMaCLB').value;
  if (!maCLB) return showToast('Vui lòng chọn Câu lạc bộ cần thu.');
  const loaiQuy = document.getElementById('campLoaiQuy').value;
  const tenDot = document.getElementById('campTenDot').value.trim();
  const soTienMacDinh = Number(document.getElementById('campSoTien').value || 0);
  const hanDong = isoToVn(document.getElementById('campHanDong').value);
  const moTa = document.getElementById('campMoTa').value.trim();
  const autoGenerateReceipts = document.getElementById('campAutoGenReceipts').checked;
  const autoSendEmail = Boolean(document.getElementById('campAutoSendEmail')?.checked);
  const nhomApDung = Array.from(document.querySelectorAll('.camp-group-chk:checked')).map(cb => cb.value);

  if (!tenDot) return showToast('Vui lòng nhập Tên đợt thu.');
  if (soTienMacDinh <= 0) return showToast('Mức thu phải lớn hơn 0 VNĐ.');
  if (!nhomApDung.length) return showToast('Vui lòng tích chọn ít nhất 1 nhóm cần thu.');

  const customMemberAmounts = {};
  getSelectedCampActiveMembers().forEach(m => {
    const key = (m.maTV || '').toUpperCase();
    if (CAMP_CUSTOM_AMOUNTS[key] !== undefined && CAMP_CUSTOM_AMOUNTS[key] > 0) {
      customMemberAmounts[key] = CAMP_CUSTOM_AMOUNTS[key];
    }
  });

  const btn = document.getElementById('btnCreateCampaign');
  btn.disabled = true;
  try {
    const res = await apiCall('createCampaign', {
      maCLB, loaiQuy, tenDot, soTienMacDinh, nhomApDung, hanDong, moTa,
      autoGenerateReceipts, autoSendEmail, customMemberAmounts
    });
    showToast(res.message);
    if (res.ok) {
      STATE.campaigns = res.campaigns;
      STATE.receipts = res.receipts;
      if (res.mailQuota !== undefined) {
        STATE.mailQuota = res.mailQuota;
        const qEl = document.getElementById('uiMailQuota');
        if (qEl) qEl.textContent = res.mailQuota;
      }
      rebuildFastIndexes();
      rebuildDropdownsAndDatalists();
      resetCampaignForm();
      markAllTabsDirty();
      renderTabIfDirty('tabCampaigns');
    }
  } catch (err) {
    showToast('Lỗi tạo đợt thu: ' + (err.message || err));
  } finally {
    btn.disabled = false;
  }
}

function renderCampaignsTable() {
  const fundFilter = document.getElementById('filterCampFundType').value;
  const statusFilter = document.getElementById('filterCampStatus').value;
  const isAdmin = STATE.user && STATE.user.vaiTro === 'admin';
  const canEdit = STATE.user && ['admin', 'thu_quy'].includes(STATE.user.vaiTro);

  const recByCamp = {};
  (STATE.receipts || []).forEach(r => {
    if (!r.maDot) return;
    if (!recByCamp[r.maDot]) recByCamp[r.maDot] = { total: 0, paid: 0, totalCnt: 0, paidCnt: 0 };
    const b = recByCamp[r.maDot];
    b.total += Number(r.soTien) || 0;
    b.totalCnt++;
    if (r.trangThai === 'DA_THANH_TOAN') {
      b.paid += Number(r.soTien) || 0;
      b.paidCnt++;
    }
  });

  const filtered = getScopedItems(STATE.campaigns).filter(c => {
    if (fundFilter !== 'ALL' && c.loaiQuy !== fundFilter) return false;
    if (statusFilter !== 'ALL' && c.trangThai !== statusFilter) return false;
    return true;
  });

  const tbody = document.getElementById('campaignsTableBody');
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;color:var(--muted);padding:20px;">Chưa có đợt thu nào khớp bộ lọc. Hãy tạo đợt thu mới ở phía trên.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map(c => {
    const st = recByCamp[c.maDot] || { total: 0, paid: 0, totalCnt: 0, paidCnt: 0 };
    const pct = st.totalCnt > 0 ? Math.round((st.paidCnt / st.totalCnt) * 100) : 0;
    const grpBadges = (c.nhomApDung || []).map(g => `<span class="badge badge-group" style="margin:2px;">${esc(groupNameByCode(g, c.maCLB))}</span>`).join(' ');
    const isClosed = c.trangThai === 'DA_DONG';
    const barCls = c.loaiQuy === 'LIEN_HOAN' ? 'party' : 'club';

    return `
      <tr>
        <td><strong>${esc(c.maDot)}</strong></td>
        <td>${clubPillHtml(c.maCLB)}</td>
        <td>${fundBadgeHtml(c.loaiQuy)}</td>
        <td>
          <div style="font-weight:700;">${esc(c.tenDot)}</div>
          <div style="font-size:11.5px;color:var(--muted);">Hạn đóng: ${esc(c.hanDong || 'Không giới hạn')}${c.moTa ? ' • ' + esc(c.moTa) : ''}</div>
        </td>
        <td style="font-weight:700;white-space:nowrap;">${formatMoney(c.soTienMacDinh)}</td>
        <td style="max-width:240px;">${grpBadges || '-'}</td>
        <td style="min-width:130px;">
          <div style="font-size:12px;font-weight:600;margin-bottom:4px;">${st.paidCnt}/${st.totalCnt} phiếu (${pct}%)</div>
          <div class="progress-track"><div class="progress-fill ${barCls}" style="width:${pct}%;"></div></div>
        </td>
        <td style="white-space:nowrap;">
          <div style="font-weight:700;color:var(--success);">${formatMoney(st.paid)}</div>
          <div style="font-size:11.5px;color:var(--muted);">/ ${formatMoney(st.total)}</div>
        </td>
        <td>
          <span class="badge ${isClosed ? 'badge-group' : 'badge-paid'}">${isClosed ? 'Đã đóng' : 'Đang mở'}</span>
        </td>
        <td style="white-space:nowrap;">
          <button type="button" class="btn btn-teal btn-sm" onclick="openGenGroupReceiptsModal('${esc(c.maDot)}')" title="Tích chọn thêm nhóm để sinh phiếu">+ Sinh phiếu</button>
          <button type="button" class="btn btn-outline btn-sm" onclick="jumpToReceiptsOfCampaign('${esc(c.maDot)}')">Xem phiếu</button>
          ${canEdit ? `<button type="button" class="btn btn-outline btn-sm" onclick="toggleCampaignStatus('${esc(c.maDot)}', '${isClosed ? 'DANG_MO' : 'DA_DONG'}')">${isClosed ? 'Mở lại' : 'Đóng đợt'}</button>` : ''}
          ${isAdmin && st.totalCnt === 0 ? `<button type="button" class="btn btn-danger btn-sm" onclick="removeCampaign('${esc(c.maDot)}')">Xóa</button>` : ''}
        </td>
      </tr>
    `;
  }).join('');
}

function openGenGroupReceiptsModal(maDot) {
  const c = _CAMPAIGN_MAP.get(maDot);
  if (!c) return;
  GEN_MODAL_CUSTOM_AMOUNTS = {};
  document.getElementById('genModalMaDot').value = maDot;
  document.getElementById('genModalTitle').textContent = `Sinh bổ sung phiếu thu — ${c.tenDot} (${maDot})`;
  document.getElementById('genModalSoTien').value = c.soTienMacDinh;
  const autoMailEl = document.getElementById('genModalAutoSendEmail');
  if (autoMailEl) autoMailEl.checked = true;

  const counts = getActiveMemberCountByGroup(c.maCLB);
  const appliedSet = new Set(c.nhomApDung || []);
  const activeGroups = (STATE.groups || []).filter(g => g.trangThai === 'HOAT_DONG' && g.maCLB === c.maCLB);

  document.getElementById('genModalGroupGrid').innerHTML = activeGroups.map(g => {
    const isChecked = appliedSet.has(g.maNhom);
    return `
      <label class="group-check-card ${isChecked ? 'checked' : ''}">
        <input type="checkbox" class="gen-modal-grp-chk" value="${esc(g.maNhom)}" ${isChecked ? 'checked' : ''} onchange="this.closest('.group-check-card').classList.toggle('checked', this.checked);renderGenModalMemberAmounts();">
        <div>
          <div class="group-check-name">${esc(g.tenNhom)}</div>
          <div class="group-check-sub">${counts[g.maNhom] || 0} thành viên hoạt động</div>
        </div>
      </label>
    `;
  }).join('');

  renderGenModalMemberAmounts();
  document.getElementById('genGroupReceiptsModal').classList.add('show');
}

function renderGenModalMemberAmounts() {
  const tbody = document.getElementById('genModalMemberAmountsList');
  if (!tbody) return;
  const maDot = document.getElementById('genModalMaDot').value;
  const c = _CAMPAIGN_MAP.get(maDot);
  if (!c) return;
  const unitPrice = Math.max(0, Number(document.getElementById('genModalSoTien')?.value || c.soTienMacDinh || 0));
  const checkedGroups = new Set(Array.from(document.querySelectorAll('.gen-modal-grp-chk:checked')).map(cb => cb.value));
  const existingSet = new Set((STATE.receipts || []).filter(r => r.maDot === maDot).map(r => (r.maTV || '').toUpperCase()));
  const pendingMembers = (STATE.members || []).filter(m =>
    m.trangThai === 'DANG_HOAT_DONG' &&
    m.maCLB === c.maCLB &&
    checkedGroups.has(m.maNhom) &&
    !existingSet.has((m.maTV || '').toUpperCase())
  );

  if (!pendingMembers.length) {
    tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;color:var(--muted);padding:10px;">Tất cả thành viên thuộc các nhóm đã chọn đều đã có phiếu thu.</td></tr>';
    return;
  }
  tbody.innerHTML = pendingMembers.map(m => {
    const key = (m.maTV || '').toUpperCase();
    const val = GEN_MODAL_CUSTOM_AMOUNTS[key] !== undefined ? GEN_MODAL_CUSTOM_AMOUNTS[key] : unitPrice;
    return `
      <tr>
        <td><strong>${esc(m.maTV)}</strong></td>
        <td>${esc(m.hoTen)}</td>
        <td><span class="badge badge-group">${esc(groupNameByCode(m.maNhom, c.maCLB))}</span></td>
        <td><input type="number" class="form-control" min="0" step="1000" value="${val}" style="padding:4px 8px;" oninput="onGenModalMemberAmountInput('${esc(key)}', this.value)"></td>
      </tr>
    `;
  }).join('');
}

function onGenModalMemberAmountInput(maTVKey, rawVal) {
  const val = Math.max(0, Math.round(Number(rawVal) || 0));
  if (val > 0) GEN_MODAL_CUSTOM_AMOUNTS[maTVKey] = val;
  else delete GEN_MODAL_CUSTOM_AMOUNTS[maTVKey];
}

function toggleAllGenModalGroups(checked) {
  document.querySelectorAll('.gen-modal-grp-chk').forEach(cb => {
    cb.checked = Boolean(checked);
    cb.closest('.group-check-card').classList.toggle('checked', cb.checked);
  });
  renderGenModalMemberAmounts();
}

async function submitGenerateGroupReceipts() {
  const maDot = document.getElementById('genModalMaDot').value;
  const soTien = Number(document.getElementById('genModalSoTien').value || 0);
  const nhomApDung = Array.from(document.querySelectorAll('.gen-modal-grp-chk:checked')).map(cb => cb.value);
  const autoSendEmail = Boolean(document.getElementById('genModalAutoSendEmail')?.checked);
  if (!nhomApDung.length) return showToast('Vui lòng tích chọn ít nhất 1 nhóm.');

  try {
    const res = await apiCall('generateCampaignReceipts', {
      maDot, soTien, nhomApDung, autoSendEmail, customMemberAmounts: GEN_MODAL_CUSTOM_AMOUNTS
    });
    showToast(res.message);
    if (res.ok) {
      STATE.campaigns = res.campaigns;
      STATE.receipts = res.receipts;
      if (res.mailQuota !== undefined) {
        STATE.mailQuota = res.mailQuota;
        const qEl = document.getElementById('uiMailQuota');
        if (qEl) qEl.textContent = res.mailQuota;
      }
      rebuildFastIndexes();
      closeModal('genGroupReceiptsModal');
      markAllTabsDirty();
      renderTabIfDirty('tabCampaigns');
    }
  } catch (err) {
    showToast('Lỗi sinh phiếu: ' + (err.message || err));
  }
}

async function toggleCampaignStatus(maDot, nextStatus) {
  try {
    const res = await apiCall('updateCampaign', { maDot, trangThai: nextStatus });
    showToast(res.message);
    if (res.ok) {
      STATE.campaigns = res.campaigns;
      rebuildFastIndexes();
      markAllTabsDirty();
      renderTabIfDirty('tabCampaigns');
    }
  } catch (err) {
    showToast('Lỗi cập nhật đợt thu: ' + (err.message || err));
  }
}

async function removeCampaign(maDot) {
  const ok = await openConfirmModal('Xóa đợt thu ' + maDot + '?');
  if (!ok) return;
  const res = await apiCall('deleteCampaign', { maDot });
  showToast(res.message);
  if (res.ok) {
    STATE.campaigns = res.campaigns;
    rebuildFastIndexes();
    rebuildDropdownsAndDatalists();
    markAllTabsDirty();
    renderTabIfDirty('tabCampaigns');
  }
}

function jumpToReceiptsOfCampaign(maDot) {
  switchTab('tabReceipts');
  const sel = document.getElementById('filterRecCampaign');
  if (sel) sel.value = maDot;
  renderReceiptsTable();
}

/* ================= TAB 2: PHIẾU THU & XÁC NHẬN THANH TOÁN ================= */

function onReceiptCampaignChange() {
  const maDot = document.getElementById('recDotThu').value;
  const c = _CAMPAIGN_MAP.get(maDot);
  if (c) {
    document.getElementById('recLoaiQuy').value = c.loaiQuy;
    document.getElementById('recSoTien').value = c.soTienMacDinh;
  }
}

function onReceiptFundTypeChange() {
  const maDot = document.getElementById('recDotThu').value;
  if (maDot) return;
  const loai = document.getElementById('recLoaiQuy').value;
  document.getElementById('recSoTien').value = loai === 'LIEN_HOAN'
    ? Number(STATE.settings.GIA_LIEN_HOAN || 150000)
    : Number(STATE.settings.GIA_QUY_CLB || 50000);
}

function onReceiptMemberInput() {
  const ma = document.getElementById('recMaTV').value.trim().toUpperCase();
  const recClub = document.getElementById('recMaCLB')?.value || '';
  const m = (recClub && _MEMBER_MAP.get(recClub + '::' + ma)) || _MEMBER_MAP.get(ma);
  if (!m) return;
  document.getElementById('recHoTen').value = m.hoTen;
  if (!recClub || m.maCLB === recClub) {
    document.getElementById('recNhom').value = m.maNhom;
  }
  document.getElementById('recEmail').value = m.email || '';
}

function resetReceiptForm() {
  document.getElementById('recDotThu').value = '';
  document.getElementById('recMaTV').value = '';
  document.getElementById('recHoTen').value = '';
  document.getElementById('recEmail').value = '';
  document.getElementById('recGhiChu').value = '';
  document.getElementById('recMarkPaidNow').checked = false;
  onReceiptFundTypeChange();
}

async function submitCreateReceipt() {
  const payload = {
    maCLB: document.getElementById('recMaCLB').value,
    maDot: document.getElementById('recDotThu').value,
    loaiQuy: document.getElementById('recLoaiQuy').value,
    maTV: document.getElementById('recMaTV').value.trim(),
    hoTen: document.getElementById('recHoTen').value.trim(),
    maNhom: document.getElementById('recNhom').value,
    email: document.getElementById('recEmail').value.trim(),
    soTien: Number(document.getElementById('recSoTien').value || 0),
    phuongThuc: document.getElementById('recPhuongThuc').value,
    ghiChu: document.getElementById('recGhiChu').value.trim(),
    markPaidNow: document.getElementById('recMarkPaidNow').checked,
    autoSendEmail: Boolean(document.getElementById('recAutoSendEmail')?.checked)
  };
  if (!payload.hoTen) return showToast('Vui lòng nhập Họ và tên người nộp.');
  if (payload.soTien <= 0) return showToast('Số tiền phải lớn hơn 0.');

  const btn = document.getElementById('btnCreateReceipt');
  btn.disabled = true;
  try {
    const res = await apiCall('createReceipt', payload);
    showToast(res.message);
    if (res.ok) {
      STATE.receipts = res.receipts;
      if (res.paymentHistory) STATE.paymentHistory = res.paymentHistory;
      if (res.mailQuota !== undefined) {
        STATE.mailQuota = res.mailQuota;
        const qEl = document.getElementById('uiMailQuota');
        if (qEl) qEl.textContent = res.mailQuota;
      }
      resetReceiptForm();
      markAllTabsDirty();
      renderTabIfDirty('tabReceipts');
    }
  } catch (err) {
    showToast('Lỗi tạo phiếu: ' + (err.message || err));
  } finally {
    btn.disabled = false;
  }
}

function getFilteredReceipts() {
  const q = (document.getElementById('filterRecSearch')?.value || '').trim().toLowerCase();
  const fundType = document.getElementById('filterRecFundType')?.value || 'ALL';
  const camp = document.getElementById('filterRecCampaign')?.value || 'ALL';
  const group = document.getElementById('filterRecGroup')?.value || 'ALL';
  const status = document.getElementById('filterRecStatus')?.value || 'ALL';

  return getScopedItems(STATE.receipts).filter(r => {
    if (fundType !== 'ALL' && r.loaiQuy !== fundType) return false;
    if (camp !== 'ALL' && r.maDot !== camp) return false;
    if (group !== 'ALL' && r.maNhom !== group) return false;
    if (status !== 'ALL' && r.trangThai !== status) return false;
    if (q) {
      const hay = [r.maPhieu, r.maTV, r.hoTen, r.tenDot, r.email, groupNameByCode(r.maNhom)].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function updatePendingReceiptsBarStats() {
  const allPending = (STATE.receipts || []).filter(r => r.trangThai === 'CHO_THANH_TOAN');
  const pendingMap = {};
  let pendingMoney = 0;
  allPending.forEach(r => {
    pendingMap[r.maPhieu] = Number(r.soTien) || 0;
    pendingMoney += Number(r.soTien) || 0;
  });

  Array.from(SELECTED_PENDING_RECEIPT_IDS).forEach(id => {
    if (pendingMap[id] === undefined) SELECTED_PENDING_RECEIPT_IDS.delete(id);
  });

  let selMoney = 0;
  SELECTED_PENDING_RECEIPT_IDS.forEach(id => { selMoney += pendingMap[id] || 0; });

  document.getElementById('recStatPendingCount').textContent = allPending.length;
  document.getElementById('recStatPendingMoney').textContent = formatMoney(pendingMoney);
  document.getElementById('recStatSelectedCount').textContent = SELECTED_PENDING_RECEIPT_IDS.size;
  document.getElementById('recStatSelectedMoney').textContent = formatMoney(selMoney);
}

function onToggleSingleReceipt(maPhieu, checked) {
  if (checked) SELECTED_PENDING_RECEIPT_IDS.add(maPhieu);
  else SELECTED_PENDING_RECEIPT_IDS.delete(maPhieu);
  updatePendingReceiptsBarStats();
}

function toggleAllPendingReceiptsCheckboxes(checked) {
  document.querySelectorAll('.rec-pay-chk:not(:disabled)').forEach(cb => {
    cb.checked = Boolean(checked);
    if (checked) SELECTED_PENDING_RECEIPT_IDS.add(cb.value);
    else SELECTED_PENDING_RECEIPT_IDS.delete(cb.value);
  });
  updatePendingReceiptsBarStats();
}

function selectAllPendingReceipts() {
  const filtered = getFilteredReceipts().filter(r => r.trangThai === 'CHO_THANH_TOAN');
  filtered.forEach(r => SELECTED_PENDING_RECEIPT_IDS.add(r.maPhieu));
  renderReceiptsTable();
  showToast(`Đã tích chọn ${filtered.length} phiếu chờ thanh toán theo bộ lọc.`);
}

function renderReceiptsTable() {
  updatePendingReceiptsBarStats();
  const filtered = getFilteredReceipts();
  const canPay = canCurrentUserConfirmPayment();
  const canMail = STATE.user && ['admin', 'thu_quy'].includes(STATE.user.vaiTro);
  const canDel = STATE.user && ['admin', 'thu_quy'].includes(STATE.user.vaiTro);

  const tbody = document.getElementById('receiptsTableBody');
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;color:var(--muted);padding:20px;">Chưa có phiếu thu nào khớp bộ lọc.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.slice(0, 300).map(r => {
    const isPending = r.trangThai === 'CHO_THANH_TOAN';
    const isChecked = isPending && SELECTED_PENDING_RECEIPT_IDS.has(r.maPhieu);
    return `
      <tr style="${isPending ? 'background:#fffbeb;' : ''}">
        <td>
          <input type="checkbox" class="rec-pay-chk" value="${esc(r.maPhieu)}" ${isChecked ? 'checked' : ''} ${!isPending ? 'disabled' : ''} onchange="onToggleSingleReceipt('${esc(r.maPhieu)}', this.checked)">
        </td>
        <td>
          <strong>${esc(r.maPhieu)}</strong>
          <div style="font-size:11px;color:var(--muted);">${esc(r.ngayLap)}</div>
        </td>
        <td>${fundBadgeHtml(r.loaiQuy)}</td>
        <td>
          <div style="font-weight:600;">${esc(r.tenDot || '-')}</div>
          <div style="font-size:11px;color:var(--muted);">${esc(r.maDot || 'Thu lẻ')}</div>
        </td>
        <td>
          <div style="font-weight:600;">${esc(r.hoTen)}</div>
          <div style="font-size:11px;color:var(--muted);">${esc(r.maTV || '-')} ${r.email ? '• ' + esc(r.email) : ''}</div>
        </td>
        <td><span class="badge badge-group">${esc(groupNameByCode(r.maNhom))}</span></td>
        <td style="font-weight:700;color:var(--primary);white-space:nowrap;">${formatMoney(r.soTien)}</td>
        <td>
          ${isPending
            ? `<span class="badge badge-unpaid">⏳ Chờ thanh toán</span>${r.lanGuiMail ? '<div style="font-size:11px;color:#b45309;margin-top:2px;">Mail: ' + esc(r.lanGuiMail) + '</div>' : ''}`
            : '<span class="badge badge-paid">✅ Đã thanh toán</span>'}
        </td>
        <td style="font-size:12px;">
          ${isPending ? '<span style="color:var(--muted);">-</span>' : `<div>${esc(r.ngayThanhToan)}</div><div style="font-size:11px;color:var(--muted);">${esc(r.nguoiXacNhan)}</div>`}
        </td>
        <td style="white-space:nowrap;">
          ${isPending ? `<button type="button" class="btn btn-outline btn-sm" onclick="openAdminInvoiceQrModal('${esc(r.maPhieu)}')">📱 QR</button> ` : ''}
          ${(isPending && canDel) ? `<button type="button" class="btn btn-outline btn-sm" onclick="openEditReceiptAmountModal('${esc(r.maPhieu)}')" title="Sửa số tiền">✏️</button> ` : ''}
          ${(isPending && canMail && r.email) ? `<button type="button" class="btn btn-warning btn-sm" onclick="sendSinglePaymentEmail('${esc(r.maPhieu)}')">📧</button> ` : ''}
          ${(isPending && canPay) ? `<button type="button" class="btn btn-success btn-sm" onclick="confirmSingleReceiptPayment('${esc(r.maPhieu)}')">💳 Thu</button> ` : ''}
          ${canDel ? `<button type="button" class="btn btn-danger btn-sm" onclick="removeReceipt('${esc(r.maPhieu)}')">Xóa</button>` : ''}
        </td>
      </tr>
    `;
  }).join('');
}

async function confirmSingleReceiptPayment(maPhieu) {
  const r = (STATE.receipts || []).find(x => x.maPhieu === maPhieu);
  if (!r) return;
  const ok = await openConfirmModal(`Xác nhận đã thu tiền phiếu ${r.maPhieu} của ${r.hoTen} (${formatMoney(r.soTien)})?`);
  if (!ok) return;
  await executeConfirmReceiptsPayment([maPhieu]);
}

async function confirmSelectedReceiptsPayment() {
  const ids = Array.from(SELECTED_PENDING_RECEIPT_IDS);
  if (!ids.length) return showToast('Vui lòng tích chọn ít nhất 1 phiếu chờ thanh toán.');
  const ok = await openConfirmModal(`Xác nhận thanh toán hàng loạt cho ${ids.length} phiếu đã chọn?`);
  if (!ok) return;
  await executeConfirmReceiptsPayment(ids);
}

async function executeConfirmReceiptsPayment(maPhieus) {
  const btn = document.getElementById('btnBatchConfirmPay');
  if (btn) btn.disabled = true;
  try {
    const res = await apiCall('confirmReceiptsPayment', { maPhieus });
    showToast(res.message);
    if (res.ok) {
      maPhieus.forEach(id => SELECTED_PENDING_RECEIPT_IDS.delete(id));
      STATE.receipts = res.receipts;
      if (res.paymentHistory) STATE.paymentHistory = res.paymentHistory;
      markAllTabsDirty();
      renderTabIfDirty('tabReceipts');
    }
  } catch (err) {
    showToast('Lỗi xác nhận thanh toán: ' + (err.message || err));
  } finally {
    if (btn) btn.disabled = false;
  }
}

function openEditReceiptAmountModal(maPhieu) {
  const r = (STATE.receipts || []).find(x => x.maPhieu === maPhieu);
  if (!r) return;
  document.getElementById('editAmtMaPhieu').value = r.maPhieu;
  document.getElementById('editAmtInfo').innerHTML = `Phiếu <strong>${esc(r.maPhieu)}</strong> — <strong>${esc(r.hoTen)}</strong> (${esc(r.maTV || '-')}) • Đợt: ${esc(r.tenDot || '-')}`;
  document.getElementById('editAmtSoTien').value = Number(r.soTien) || 0;
  document.getElementById('editAmtGhiChu').value = r.ghiChu || '';
  document.getElementById('editReceiptAmountModal').classList.add('show');
}

async function submitEditReceiptAmount() {
  const maPhieu = document.getElementById('editAmtMaPhieu').value;
  const soTien = Number(document.getElementById('editAmtSoTien').value || 0);
  const ghiChu = document.getElementById('editAmtGhiChu').value.trim();
  if (soTien <= 0) return showToast('Số tiền phải lớn hơn 0 VNĐ.');

  const btn = document.getElementById('btnSaveEditReceiptAmount');
  btn.disabled = true;
  try {
    const res = await apiCall('updateReceiptAmount', { maPhieu, soTien, ghiChu });
    showToast(res.message);
    if (res.ok) {
      STATE.receipts = res.receipts;
      closeModal('editReceiptAmountModal');
      markAllTabsDirty();
      renderTabIfDirty('tabReceipts');
    }
  } catch (err) {
    showToast('Lỗi cập nhật số tiền: ' + (err.message || err));
  } finally {
    btn.disabled = false;
  }
}

async function removeReceipt(maPhieu) {
  const ok = await openConfirmModal('Xóa phiếu thu ' + maPhieu + '?');
  if (!ok) return;
  const res = await apiCall('deleteReceipt', { maPhieu });
  showToast(res.message);
  if (res.ok) {
    SELECTED_PENDING_RECEIPT_IDS.delete(maPhieu);
    STATE.receipts = res.receipts;
    markAllTabsDirty();
    renderTabIfDirty('tabReceipts');
  }
}

async function sendSinglePaymentEmail(maPhieu) {
  const ok = await openConfirmModal(`Gửi email thông báo đóng tiền (kèm link QR) cho phiếu ${maPhieu}?`);
  if (!ok) return;
  const res = await apiCall('sendPaymentRequestEmails', { maPhieus: [maPhieu] });
  showToast(res.message);
  if (res.ok) {
    STATE.receipts = res.receipts;
    if (res.mailQuota !== undefined) {
      STATE.mailQuota = res.mailQuota;
      document.getElementById('uiMailQuota').textContent = STATE.mailQuota;
    }
    renderReceiptsTable();
  }
}

async function sendSelectedPaymentEmails() {
  const ids = Array.from(SELECTED_PENDING_RECEIPT_IDS);
  if (!ids.length) return showToast('Vui lòng tích chọn ít nhất 1 phiếu chờ thanh toán để gửi email.');
  const ok = await openConfirmModal(`Gửi email thông báo đóng quỹ kèm link VietQR cho ${ids.length} phiếu đã chọn?`);
  if (!ok) return;
  const btn = document.getElementById('btnBatchSendPayMail');
  if (btn) btn.disabled = true;
  try {
    const res = await apiCall('sendPaymentRequestEmails', { maPhieus: ids });
    showToast(res.message);
    if (res.ok) {
      STATE.receipts = res.receipts;
      if (res.mailQuota !== undefined) {
        STATE.mailQuota = res.mailQuota;
        document.getElementById('uiMailQuota').textContent = STATE.mailQuota;
      }
      renderReceiptsTable();
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function runManualBankOpenApiSync() {
  try {
    const res = await apiCall('syncBankOpenApiPayments', {});
    showToast(res.message);
    if (res.ok) {
      if (res.receipts) STATE.receipts = res.receipts;
      if (res.paymentHistory) STATE.paymentHistory = res.paymentHistory;
      markAllTabsDirty();
      renderTabIfDirty(_ACTIVE_TAB_ID);
    }
  } catch (err) {
    showToast('Lỗi đối soát BankOpenAPI: ' + (err.message || err));
  }
}

/* ================= TAB 3: THỐNG KÊ TỪNG LOẠI QUỸ ================= */

function renderStatsTab() {
  const scopedReceiptsAll = getScopedItems(STATE.receipts);
  const scopedCampaignsAll = getScopedItems(STATE.campaigns);
  const summary = computeFundSummary(scopedReceiptsAll, scopedCampaignsAll);
  document.getElementById('statsHeroGrid').innerHTML = buildFundHeroCardsHtml(summary);

  // Bảng 0: Thống kê tổng hợp theo từng Câu lạc bộ
  const tbodyClub = document.getElementById('statsByClubBody');
  if (tbodyClub) {
    const clubsToShow = STATE.selectedClub === 'ALL' ? (STATE.clubs || []) : (STATE.clubs || []).filter(c => c.maCLB === STATE.selectedClub);
    if (!clubsToShow.length) {
      tbodyClub.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:16px;">Chưa có câu lạc bộ nào.</td></tr>';
    } else {
      tbodyClub.innerHTML = clubsToShow.map(clb => {
        const grpCnt = (STATE.groups || []).filter(g => g.maCLB === clb.maCLB && g.trangThai === 'HOAT_DONG').length;
        const memCnt = (STATE.members || []).filter(m => m.maCLB === clb.maCLB && m.trangThai === 'DANG_HOAT_DONG').length;
        const cRecs = (STATE.receipts || []).filter(r => r.maCLB === clb.maCLB);
        let qPaid = 0, qPend = 0, pPaid = 0, pPend = 0;
        cRecs.forEach(r => {
          const amt = Number(r.soTien) || 0;
          if (r.loaiQuy === 'LIEN_HOAN') {
            if (r.trangThai === 'DA_THANH_TOAN') pPaid += amt; else pPend += amt;
          } else {
            if (r.trangThai === 'DA_THANH_TOAN') qPaid += amt; else qPend += amt;
          }
        });
        const totPaid = qPaid + pPaid;
        const totPend = qPend + pPend;
        const totAll = totPaid + totPend;
        const pct = totAll > 0 ? Math.round((totPaid / totAll) * 100) : 0;
        return `
          <tr>
            <td><strong>${esc(clb.tenCLB)}</strong><div style="font-size:11px;color:var(--muted);">${esc(clb.maCLB)}</div></td>
            <td><strong>${grpCnt}</strong> nhóm • <strong>${memCnt}</strong> TV</td>
            <td><span style="color:var(--club);font-weight:700;">${formatMoney(qPaid)}</span> / <span style="color:var(--danger);">${formatMoney(qPend)}</span></td>
            <td><span style="color:var(--party);font-weight:700;">${formatMoney(pPaid)}</span> / <span style="color:var(--danger);">${formatMoney(pPend)}</span></td>
            <td style="font-weight:800;color:var(--success);">${formatMoney(totPaid)}</td>
            <td style="font-weight:700;color:${totPend > 0 ? 'var(--danger)' : 'var(--muted)'};">${formatMoney(totPend)}</td>
            <td style="min-width:120px;">
              <div style="font-size:11.5px;font-weight:700;margin-bottom:3px;">${pct}%</div>
              <div class="progress-track"><div class="progress-fill club" style="width:${pct}%;"></div></div>
            </td>
          </tr>
        `;
      }).join('');
    }
  }

  // Bảng 1: Thống kê theo từng đợt thu
  const fundFilter = document.getElementById('filterStatsFundType').value;
  const camps = scopedCampaignsAll.filter(c => fundFilter === 'ALL' || c.loaiQuy === fundFilter);
  const campRecs = {};
  scopedReceiptsAll.forEach(r => {
    const key = r.maDot || '__LE_' + r.loaiQuy;
    if (!campRecs[key]) campRecs[key] = { total: 0, paid: 0, pending: 0, totalCnt: 0, paidCnt: 0 };
    const b = campRecs[key];
    const amt = Number(r.soTien) || 0;
    b.total += amt;
    b.totalCnt++;
    if (r.trangThai === 'DA_THANH_TOAN') { b.paid += amt; b.paidCnt++; }
    else { b.pending += amt; }
  });

  const tbodyCamp = document.getElementById('statsByCampaignBody');
  if (!camps.length) {
    tbodyCamp.innerHTML = '<tr><td colspan="10" style="text-align:center;color:var(--muted);padding:18px;">Chưa có đợt thu nào để thống kê.</td></tr>';
  } else {
    tbodyCamp.innerHTML = camps.map(c => {
      const st = campRecs[c.maDot] || { total: 0, paid: 0, pending: 0, totalCnt: 0, paidCnt: 0 };
      const pct = st.total > 0 ? Math.round((st.paid / st.total) * 100) : 0;
      const grps = (c.nhomApDung || []).map(g => groupNameByCode(g, c.maCLB)).join(', ');
      const barCls = c.loaiQuy === 'LIEN_HOAN' ? 'party' : 'club';
      return `
        <tr>
          <td><strong>${esc(c.maDot)}</strong></td>
          <td>${clubPillHtml(c.maCLB)}</td>
          <td>${fundBadgeHtml(c.loaiQuy)}</td>
          <td style="font-weight:600;">${esc(c.tenDot)}</td>
          <td style="font-size:12px;color:var(--muted);">${esc(grps || '-')}</td>
          <td><strong>${st.paidCnt}</strong> / ${st.totalCnt} phiếu</td>
          <td style="font-weight:600;">${formatMoney(st.total)}</td>
          <td style="font-weight:700;color:var(--success);">${formatMoney(st.paid)}</td>
          <td style="font-weight:700;color:${st.pending > 0 ? 'var(--danger)' : 'var(--muted)'};">${formatMoney(st.pending)}</td>
          <td style="min-width:120px;">
            <div style="font-size:11.5px;font-weight:700;margin-bottom:3px;">${pct}%</div>
            <div class="progress-track"><div class="progress-fill ${barCls}" style="width:${pct}%;"></div></div>
          </td>
        </tr>
      `;
    }).join('');
  }

  // Bảng 2: Thống kê theo từng nhóm CLB
  const selCamp = document.getElementById('filterStatsGroupCampaign').value;
  const scopedReceipts = scopedReceiptsAll.filter(r => selCamp === 'ALL' || r.maDot === selCamp);
  const memCounts = getActiveMemberCountByGroup();
  const grpStats = {};

  (STATE.groups || []).forEach(g => {
    grpStats[g.maNhom] = {
      maNhom: g.maNhom, tenNhom: g.tenNhom,
      clubPaid: 0, clubPending: 0, partyPaid: 0, partyPending: 0
    };
  });

  scopedReceipts.forEach(r => {
    const code = r.maNhom || 'KHAC';
    if (!grpStats[code]) {
      grpStats[code] = { maNhom: code, tenNhom: groupNameByCode(code), clubPaid: 0, clubPending: 0, partyPaid: 0, partyPending: 0 };
    }
    const amt = Number(r.soTien) || 0;
    const isPaid = r.trangThai === 'DA_THANH_TOAN';
    if (r.loaiQuy === 'LIEN_HOAN') {
      if (isPaid) grpStats[code].partyPaid += amt;
      else grpStats[code].partyPending += amt;
    } else {
      if (isPaid) grpStats[code].clubPaid += amt;
      else grpStats[code].clubPending += amt;
    }
  });

  const rows = Object.values(grpStats);
  const tbodyGrp = document.getElementById('statsByGroupBody');
  if (!rows.length) {
    tbodyGrp.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:18px;">Chưa có dữ liệu nhóm.</td></tr>';
  } else {
    tbodyGrp.innerHTML = rows.map(g => {
      const totalPaid = g.clubPaid + g.partyPaid;
      const totalPend = g.clubPending + g.partyPending;
      const grand = totalPaid + totalPend;
      const pct = grand > 0 ? Math.round((totalPaid / grand) * 100) : 0;
      return `
        <tr>
          <td><strong>${esc(g.tenNhom)}</strong> <span style="font-size:11px;color:var(--muted);">(${esc(g.maNhom)})</span></td>
          <td><strong>${memCounts[g.maNhom] || 0}</strong> TV</td>
          <td>
            <span style="color:var(--club);font-weight:700;">${formatMoney(g.clubPaid)}</span>
            <span style="font-size:11.5px;color:var(--muted);"> / Thiếu: ${formatMoney(g.clubPending)}</span>
          </td>
          <td>
            <span style="color:var(--party);font-weight:700;">${formatMoney(g.partyPaid)}</span>
            <span style="font-size:11.5px;color:var(--muted);"> / Thiếu: ${formatMoney(g.partyPending)}</span>
          </td>
          <td style="font-weight:700;color:var(--success);">${formatMoney(totalPaid)}</td>
          <td style="font-weight:700;color:${totalPend > 0 ? 'var(--danger)' : 'var(--muted)'};">${formatMoney(totalPend)}</td>
          <td style="min-width:120px;">
            <div style="font-size:11.5px;font-weight:700;margin-bottom:3px;">${pct}%</div>
            <div class="progress-track"><div class="progress-fill success" style="width:${pct}%;"></div></div>
          </td>
        </tr>
      `;
    }).join('');
  }

  renderStatsByMember();
}

function computePerMemberStats(scopedReceipts, scopedMembers, campFilter) {
  const map = {};
  const addClubGroup = (row, maCLB, maNhom) => {
    const cgKey = `${maCLB || ''}::${maNhom || ''}`;
    if (!row._cgSet.has(cgKey) && (maCLB || maNhom)) {
      row._cgSet.add(cgKey);
      row.clubGroups.push({ maCLB: maCLB || '', maNhom: maNhom || '' });
    }
  };
  (scopedMembers || []).forEach(m => {
    const key = (m.maTV || m.hoTen || '').trim().toUpperCase();
    if (!key) return;
    if (!map[key]) {
      map[key] = {
        maTV: m.maTV || '',
        hoTen: m.hoTen || '',
        email: m.email || '',
        maCLB: m.maCLB || '',
        maNhom: m.maNhom || '',
        clubGroups: [],
        _cgSet: new Set(),
        totalReceipts: 0,
        paidReceipts: 0,
        clubPaid: 0,
        clubPending: 0,
        partyPaid: 0,
        partyPending: 0
      };
    } else {
      if (!map[key].email && m.email) map[key].email = m.email;
    }
    addClubGroup(map[key], m.maCLB, m.maNhom);
  });

  (scopedReceipts || []).forEach(r => {
    if (campFilter && campFilter !== 'ALL' && r.maDot !== campFilter) return;
    const key = (r.maTV || r.hoTen || '').trim().toUpperCase();
    if (!key) return;
    if (!map[key]) {
      map[key] = {
        maTV: r.maTV || '',
        hoTen: r.hoTen || '(Chưa rõ)',
        email: r.email || '',
        maCLB: r.maCLB || '',
        maNhom: r.maNhom || '',
        clubGroups: [],
        _cgSet: new Set(),
        totalReceipts: 0,
        paidReceipts: 0,
        clubPaid: 0,
        clubPending: 0,
        partyPaid: 0,
        partyPending: 0
      };
    }
    const row = map[key];
    addClubGroup(row, r.maCLB, r.maNhom);
    const amt = Number(r.soTien) || 0;
    const isPaid = r.trangThai === 'DA_THANH_TOAN';
    row.totalReceipts++;
    if (isPaid) row.paidReceipts++;
    if (r.loaiQuy === 'LIEN_HOAN') {
      if (isPaid) row.partyPaid += amt; else row.partyPending += amt;
    } else {
      if (isPaid) row.clubPaid += amt; else row.clubPending += amt;
    }
  });

  return Object.values(map).map(x => {
    x.totalPaid = x.clubPaid + x.partyPaid;
    x.totalPending = x.clubPending + x.partyPending;
    const grand = x.totalPaid + x.totalPending;
    x.pct = grand > 0 ? Math.round((x.totalPaid / grand) * 100) : (x.totalReceipts === 0 ? 0 : 100);
    return x;
  }).sort((a, b) => {
    if (b.totalPending !== a.totalPending) return b.totalPending - a.totalPending;
    if (b.totalPaid !== a.totalPaid) return b.totalPaid - a.totalPaid;
    return (a.hoTen || '').localeCompare(b.hoTen || '', 'vi');
  });
}

function renderStatsByMember() {
  const tbody = document.getElementById('statsByMemberBody');
  const tfoot = document.getElementById('statsByMemberFooter');
  if (!tbody) return;

  const campFilter = document.getElementById('filterStatsGroupCampaign')?.value || 'ALL';
  const q = (document.getElementById('filterStatsMemberSearch')?.value || '').trim().toLowerCase();
  const statusFilter = document.getElementById('filterStatsMemberStatus')?.value || 'ALL';

  const scopedReceipts = getScopedItems(STATE.receipts);
  const scopedMembers = getScopedItems(STATE.members);
  const allRows = computePerMemberStats(scopedReceipts, scopedMembers, campFilter);

  const filtered = allRows.filter(x => {
    if (statusFilter === 'CON_NO' && x.totalPending <= 0) return false;
    if (statusFilter === 'DA_DU' && !(x.totalReceipts > 0 && x.totalPending === 0)) return false;
    if (statusFilter === 'CHUA_CO_PHIEU' && x.totalReceipts > 0) return false;
    if (q) {
      const cgHay = (x.clubGroups || []).map(cg => `${cg.maCLB} ${clubNameByCode(cg.maCLB)} ${cg.maNhom} ${groupNameByCode(cg.maNhom, cg.maCLB)}`).join(' ');
      const hay = `${x.maTV} ${x.hoTen} ${x.email} ${cgHay}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:var(--muted);padding:18px;">Không có sinh viên nào khớp bộ lọc.</td></tr>';
    if (tfoot) tfoot.innerHTML = '';
    return;
  }

  let sumClubPaid = 0, sumClubPend = 0, sumPartyPaid = 0, sumPartyPend = 0, sumPaid = 0, sumPend = 0, sumRec = 0, sumPaidRec = 0;

  tbody.innerHTML = filtered.map(x => {
    sumClubPaid += x.clubPaid;
    sumClubPend += x.clubPending;
    sumPartyPaid += x.partyPaid;
    sumPartyPend += x.partyPending;
    sumPaid += x.totalPaid;
    sumPend += x.totalPending;
    sumRec += x.totalReceipts;
    sumPaidRec += x.paidReceipts;

    const statusBadge = x.totalReceipts === 0
      ? '<span class="badge badge-group">Chưa có phiếu</span>'
      : (x.totalPending === 0
        ? '<span class="badge badge-paid">100%</span>'
        : `<span class="badge badge-unpaid">${x.pct}%</span>`);

    return `
      <tr>
        <td>
          <strong>${esc(x.hoTen)}</strong>
          <div style="font-size:11.5px;color:var(--muted);">${esc(x.maTV || '-')}${x.email ? ' • ' + esc(x.email) : ''}</div>
        </td>
        <td>
          ${(x.clubGroups && x.clubGroups.length ? x.clubGroups : [{ maCLB: x.maCLB, maNhom: x.maNhom }]).map(cg => `
            <div style="margin-bottom:3px;">
              <span style="font-size:11.5px;font-weight:600;color:var(--primary);">${esc(clubNameByCode(cg.maCLB))}</span>
              <span class="badge badge-group" style="margin-left:3px;">${esc(groupNameByCode(cg.maNhom, cg.maCLB))}</span>
            </div>
          `).join('')}
        </td>
        <td><strong>${x.paidReceipts}</strong> / ${x.totalReceipts} phiếu</td>
        <td>
          <span style="color:var(--club);font-weight:700;">${formatMoney(x.clubPaid)}</span>
          <div style="font-size:11px;color:var(--muted);">Thiếu: ${formatMoney(x.clubPending)}</div>
        </td>
        <td>
          <span style="color:var(--party);font-weight:700;">${formatMoney(x.partyPaid)}</span>
          <div style="font-size:11px;color:var(--muted);">Thiếu: ${formatMoney(x.partyPending)}</div>
        </td>
        <td style="font-weight:700;color:var(--success);white-space:nowrap;">${formatMoney(x.totalPaid)}</td>
        <td style="font-weight:700;color:${x.totalPending > 0 ? 'var(--danger)' : 'var(--muted)'};white-space:nowrap;">${formatMoney(x.totalPending)}</td>
        <td style="min-width:110px;">
          <div style="margin-bottom:4px;">${statusBadge}</div>
          <div class="progress-track"><div class="progress-fill ${x.totalPending === 0 && x.totalReceipts > 0 ? 'success' : 'club'}" style="width:${x.pct}%;"></div></div>
        </td>
      </tr>
    `;
  }).join('');

  if (tfoot) {
    const grandAll = sumPaid + sumPend;
    const totalPct = grandAll > 0 ? Math.round((sumPaid / grandAll) * 100) : 0;
    tfoot.innerHTML = `
      <tr style="background:#f1f5f9;font-weight:700;">
        <td colspan="2">TỔNG CỘNG (${filtered.length} sinh viên)</td>
        <td>${sumPaidRec} / ${sumRec} phiếu</td>
        <td>${formatMoney(sumClubPaid)} <span style="font-size:11px;color:var(--muted);font-weight:500;">(Thiếu: ${formatMoney(sumClubPend)})</span></td>
        <td>${formatMoney(sumPartyPaid)} <span style="font-size:11px;color:var(--muted);font-weight:500;">(Thiếu: ${formatMoney(sumPartyPend)})</span></td>
        <td style="color:var(--success);">${formatMoney(sumPaid)}</td>
        <td style="color:${sumPend > 0 ? 'var(--danger)' : 'var(--muted)'};">${formatMoney(sumPend)}</td>
        <td>${totalPct}%</td>
      </tr>
    `;
  }
}

function exportFundStatsExcel() {
  const summary = computeFundSummary(STATE.receipts, STATE.campaigns);
  const clubName = (STATE.settings && STATE.settings.TEN_CLB) || 'CÂU LẠC BỘ';
  const rowsCamp = (STATE.campaigns || []).map((c, idx) => {
    const recs = (STATE.receipts || []).filter(r => r.maDot === c.maDot);
    const total = recs.reduce((s, r) => s + (Number(r.soTien) || 0), 0);
    const paid = recs.filter(r => r.trangThai === 'DA_THANH_TOAN').reduce((s, r) => s + (Number(r.soTien) || 0), 0);
    return `<tr>
      <td>${idx + 1}</td>
      <td>${esc(c.maDot)}</td>
      <td>${esc(FUND_NAMES[c.loaiQuy] || c.loaiQuy)}</td>
      <td>${esc(c.tenDot)}</td>
      <td>${esc((c.nhomApDung || []).map(groupNameByCode).join(', '))}</td>
      <td style="text-align:right;mso-number-format:'#,##0';">${total}</td>
      <td style="text-align:right;mso-number-format:'#,##0';">${paid}</td>
      <td style="text-align:right;mso-number-format:'#,##0';">${total - paid}</td>
    </tr>`;
  }).join('');

  const htmlDoc = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
    <head><meta charset="UTF-8"><style>table{border-collapse:collapse;}th,td{border:1px solid #334155;padding:6px 8px;font-family:Arial;font-size:10.5pt;}th{background:#dbeafe;font-weight:bold;}</style></head>
    <body>
      <h3>BÁO CÁO THỐNG KÊ TỪNG LOẠI QUỸ — ${esc(clubName)} (Ngày ${esc(STATE.todayStr)})</h3>
      <table>
        <thead><tr><th>Loại quỹ</th><th>Số đợt thu</th><th>Tổng dự thu (VNĐ)</th><th>Thực thu (VNĐ)</th><th>Còn thiếu (VNĐ)</th></tr></thead>
        <tbody>
          <tr><td>Quỹ Câu Lạc Bộ</td><td>${summary.QUY_CLB.campaignsCount}</td><td style="mso-number-format:'#,##0';">${summary.QUY_CLB.total}</td><td style="mso-number-format:'#,##0';">${summary.QUY_CLB.paid}</td><td style="mso-number-format:'#,##0';">${summary.QUY_CLB.pending}</td></tr>
          <tr><td>Tiền Liên Hoan</td><td>${summary.LIEN_HOAN.campaignsCount}</td><td style="mso-number-format:'#,##0';">${summary.LIEN_HOAN.total}</td><td style="mso-number-format:'#,##0';">${summary.LIEN_HOAN.paid}</td><td style="mso-number-format:'#,##0';">${summary.LIEN_HOAN.pending}</td></tr>
          <tr style="font-weight:bold;background:#f1f5f9;"><td>TỔNG CỘNG</td><td>${summary.ALL.campaignsCount}</td><td style="mso-number-format:'#,##0';">${summary.ALL.total}</td><td style="mso-number-format:'#,##0';">${summary.ALL.paid}</td><td style="mso-number-format:'#,##0';">${summary.ALL.pending}</td></tr>
        </tbody>
      </table>
      <br>
      <h4>CHI TIẾT THEO TỪNG ĐỢT THU</h4>
      <table>
        <thead><tr><th>STT</th><th>Mã đợt</th><th>Loại quỹ</th><th>Tên đợt</th><th>Các nhóm áp dụng</th><th>Dự thu</th><th>Thực thu</th><th>Còn thiếu</th></tr></thead>
        <tbody>${rowsCamp}</tbody>
      </table>
      <br>
      <h4>THỐNG KÊ TỔNG HỢP THEO TỪNG SINH VIÊN / THÀNH VIÊN</h4>
      <table>
        <thead><tr><th>STT</th><th>MSSV / Mã TV</th><th>Họ tên</th><th>CLB</th><th>Nhóm</th><th>Số phiếu (Đã đóng/Tổng)</th><th>Quỹ CLB (Đã đóng)</th><th>Quỹ CLB (Thiếu)</th><th>Liên hoan (Đã đóng)</th><th>Liên hoan (Thiếu)</th><th>Tổng đã đóng</th><th>Tổng còn thiếu</th></tr></thead>
        <tbody>${computePerMemberStats(getScopedItems(STATE.receipts), getScopedItems(STATE.members), 'ALL').map((m, i) => `<tr>
          <td>${i + 1}</td>
          <td>${esc(m.maTV)}</td>
          <td>${esc(m.hoTen)}</td>
          <td>${esc((m.clubGroups || []).map(cg => clubNameByCode(cg.maCLB)).filter((v, idx, a) => a.indexOf(v) === idx).join(', ') || clubNameByCode(m.maCLB))}</td>
          <td>${esc((m.clubGroups || []).map(cg => groupNameByCode(cg.maNhom, cg.maCLB)).join(', ') || groupNameByCode(m.maNhom, m.maCLB))}</td>
          <td>${m.paidReceipts}/${m.totalReceipts}</td>
          <td style="text-align:right;mso-number-format:'#,##0';">${m.clubPaid}</td>
          <td style="text-align:right;mso-number-format:'#,##0';">${m.clubPending}</td>
          <td style="text-align:right;mso-number-format:'#,##0';">${m.partyPaid}</td>
          <td style="text-align:right;mso-number-format:'#,##0';">${m.partyPending}</td>
          <td style="text-align:right;mso-number-format:'#,##0';">${m.totalPaid}</td>
          <td style="text-align:right;mso-number-format:'#,##0';">${m.totalPending}</td>
        </tr>`).join('')}</tbody>
      </table>
    </body></html>`;

  const blob = new Blob(['\uFEFF' + htmlDoc], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `Thong_Ke_Quy_CLB_Lien_Hoan_${todayIso()}.xls`;
  a.click();
}

function exportReceiptsCsv() {
  const headers = ['Mã phiếu', 'Ngày lập', 'Loại quỹ', 'Mã đợt', 'Tên đợt', 'Mã TV', 'Họ tên', 'Nhóm', 'Email', 'Số tiền', 'Hình thức', 'Trạng thái', 'Ngày thanh toán', 'Người xác nhận', 'Ghi chú'];
  const rows = (STATE.receipts || []).map(r => [
    r.maPhieu, r.ngayLap, FUND_NAMES[r.loaiQuy] || r.loaiQuy, r.maDot, r.tenDot,
    r.maTV, r.hoTen, groupNameByCode(r.maNhom), r.email, r.soTien, r.phuongThuc,
    r.trangThai === 'DA_THANH_TOAN' ? 'Đã thanh toán' : 'Chờ thanh toán',
    r.ngayThanhToan, r.nguoiXacNhan, r.ghiChu
  ]);
  const csv = '\uFEFF' + [headers, ...rows].map(row => row.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `So_Phieu_Thu_CLB_${todayIso()}.csv`;
  a.click();
}

/* ================= TAB 4: NHÓM & THÀNH VIÊN CLB ================= */

function renderClubsTable() {
  const tbody = document.getElementById('clubsTableBody');
  if (!tbody) return;
  const isAdmin = STATE.user && STATE.user.vaiTro === 'admin';
  const clubs = STATE.clubs || [];
  if (!clubs.length) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:var(--muted);padding:18px;">Chưa có câu lạc bộ nào. Hãy bấm "+ Tạo CLB mới".</td></tr>';
    return;
  }
  tbody.innerHTML = clubs.map(c => {
    const grpCnt = (STATE.groups || []).filter(g => g.maCLB === c.maCLB && g.trangThai === 'HOAT_DONG').length;
    const memCnt = (STATE.members || []).filter(m => m.maCLB === c.maCLB && m.trangThai === 'DANG_HOAT_DONG').length;
    const bankLabel = c.nganHangStk
      ? `<strong>${esc(c.nganHangTen || 'NH')}</strong>: ${esc(c.nganHangStk)}`
      : '<span style="color:var(--muted);">Dùng TK chung hệ thống</span>';
    return `
      <tr>
        <td><strong>${esc(c.maCLB)}</strong></td>
        <td><div style="font-weight:700;color:var(--primary);">${esc(c.tenCLB)}</div><div style="font-size:11.5px;color:var(--muted);">${esc(c.moTa || '')}</div></td>
        <td>${esc(c.chuNhiem || '-')}</td>
        <td><strong>${grpCnt}</strong> nhóm • <strong>${memCnt}</strong> TV</td>
        <td style="font-size:12px;">${bankLabel}</td>
        <td>
          <button type="button" class="btn btn-teal btn-sm" onclick="copyStudentPortalLink('${esc(c.maCLB)}')">🔗 Copy link SV</button>
        </td>
        <td><span class="badge ${c.trangThai === 'HOAT_DONG' ? 'badge-paid' : 'badge-unpaid'}">${c.trangThai === 'HOAT_DONG' ? 'Hoạt động' : 'Ngừng'}</span></td>
        <td style="white-space:nowrap;">
          ${isAdmin ? `<button type="button" class="btn btn-outline btn-sm" onclick="editClub('${esc(c.maCLB)}')">Sửa</button> ` : ''}
          ${isAdmin ? `<button type="button" class="btn btn-danger btn-sm" onclick="removeClub('${esc(c.maCLB)}')">Xóa</button>` : ''}
        </td>
      </tr>
    `;
  }).join('');
}

function openClubModal() {
  document.getElementById('clubModalTitle').textContent = 'Tạo Câu Lạc Bộ Mới';
  ['clbMaCLB', 'clbTenCLB', 'clbTenVietTat', 'clbChuNhiem', 'clbMoTa', 'clbNganHangBin', 'clbNganHangTen', 'clbNganHangStk', 'clbNganHangChuTk'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  document.getElementById('clbMaCLB').readOnly = false;
  document.getElementById('clbTrangThai').value = 'HOAT_DONG';
  document.getElementById('clubModal').classList.add('show');
}

function editClub(maCLB) {
  const c = _CLUB_MAP.get(maCLB);
  if (!c) return;
  document.getElementById('clubModalTitle').textContent = 'Cập nhật CLB: ' + c.tenCLB;
  document.getElementById('clbMaCLB').value = c.maCLB;
  document.getElementById('clbMaCLB').readOnly = true;
  document.getElementById('clbTenCLB').value = c.tenCLB || '';
  document.getElementById('clbTenVietTat').value = c.tenVietTat || '';
  document.getElementById('clbChuNhiem').value = c.chuNhiem || '';
  document.getElementById('clbMoTa').value = c.moTa || '';
  document.getElementById('clbNganHangBin').value = c.nganHangBin || '';
  document.getElementById('clbNganHangTen').value = c.nganHangTen || '';
  document.getElementById('clbNganHangStk').value = c.nganHangStk || '';
  document.getElementById('clbNganHangChuTk').value = c.nganHangChuTk || '';
  document.getElementById('clbTrangThai').value = c.trangThai || 'HOAT_DONG';
  document.getElementById('clubModal').classList.add('show');
}

async function submitClubModal() {
  const res = await apiCall('saveClub', {
    maCLB: document.getElementById('clbMaCLB').value.trim(),
    tenCLB: document.getElementById('clbTenCLB').value.trim(),
    tenVietTat: document.getElementById('clbTenVietTat').value.trim(),
    chuNhiem: document.getElementById('clbChuNhiem').value.trim(),
    moTa: document.getElementById('clbMoTa').value.trim(),
    nganHangBin: document.getElementById('clbNganHangBin').value.trim(),
    nganHangTen: document.getElementById('clbNganHangTen').value.trim(),
    nganHangStk: document.getElementById('clbNganHangStk').value.trim(),
    nganHangChuTk: document.getElementById('clbNganHangChuTk').value.trim(),
    trangThai: document.getElementById('clbTrangThai').value
  });
  showToast(res.message);
  if (res.ok) {
    STATE.clubs = res.clubs;
    if (res.groups) STATE.groups = res.groups;
    rebuildFastIndexes();
    rebuildDropdownsAndDatalists();
    closeModal('clubModal');
    markAllTabsDirty();
    renderTabIfDirty(_ACTIVE_TAB_ID || 'tabMembers');
  }
}

async function removeClub(maCLB) {
  const ok = await openConfirmModal('Xóa Câu lạc bộ ' + clubNameByCode(maCLB) + ' (' + maCLB + ')?');
  if (!ok) return;
  const res = await apiCall('deleteClub', { maCLB });
  showToast(res.message);
  if (res.ok) {
    STATE.clubs = res.clubs;
    if (STATE.selectedClub === maCLB) STATE.selectedClub = 'ALL';
    rebuildFastIndexes();
    rebuildDropdownsAndDatalists();
    markAllTabsDirty();
    renderTabIfDirty('tabMembers');
  }
}

function renderGroupsTable() {
  const counts = getActiveMemberCountByGroup();
  const isAdmin = STATE.user && STATE.user.vaiTro === 'admin';
  const canEdit = STATE.user && ['admin', 'thu_quy', 'truong_nhom'].includes(STATE.user.vaiTro);
  const tbody = document.getElementById('groupsTableBody');
  const scopedGroups = getScopedItems(STATE.groups);
  if (!scopedGroups.length) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:var(--muted);padding:18px;">Chưa có nhóm nào trong CLB này.</td></tr>';
    return;
  }
  tbody.innerHTML = scopedGroups.map(g => `
    <tr>
      <td>${clubPillHtml(g.maCLB)}</td>
      <td><strong>${esc(g.maNhom)}</strong></td>
      <td style="font-weight:700;color:var(--primary);">${esc(g.tenNhom)}</td>
      <td>${esc(g.truongNhom || '-')}</td>
      <td><strong>${counts[g.maCLB + '::' + g.maNhom] || 0}</strong> TV</td>
      <td style="font-size:12px;color:var(--muted);">${esc(g.moTa || '-')}</td>
      <td><span class="badge ${g.trangThai === 'HOAT_DONG' ? 'badge-paid' : 'badge-unpaid'}">${g.trangThai === 'HOAT_DONG' ? 'Hoạt động' : 'Tạm ngưng'}</span></td>
      <td style="white-space:nowrap;">
        ${canEdit ? `<button type="button" class="btn btn-outline btn-sm" onclick="editGroup('${esc(g.maNhom)}', '${esc(g.maCLB)}')">Sửa</button> ` : ''}
        ${isAdmin ? `<button type="button" class="btn btn-danger btn-sm" onclick="removeGroup('${esc(g.maNhom)}', '${esc(g.maCLB)}')">Xóa</button>` : ''}
      </td>
    </tr>
  `).join('');
}

function openGroupModal() {
  document.getElementById('groupModalTitle').textContent = 'Thêm Nhóm / Ban Mới';
  const grpClub = document.getElementById('grpMaCLB');
  if (grpClub) {
    grpClub.disabled = false;
    grpClub.value = getDefaultActiveClubCode();
  }
  document.getElementById('grpMaNhom').value = '';
  document.getElementById('grpMaNhom').readOnly = false;
  document.getElementById('grpTenNhom').value = '';
  document.getElementById('grpTruongNhom').value = '';
  document.getElementById('grpMoTa').value = '';
  document.getElementById('grpTrangThai').value = 'HOAT_DONG';
  document.getElementById('groupModal').classList.add('show');
}

function editGroup(maNhom, maCLB) {
  const g = _GROUP_MAP.get((maCLB ? maCLB + '::' : '') + maNhom) || _GROUP_MAP.get(maNhom);
  if (!g) return;
  document.getElementById('groupModalTitle').textContent = 'Cập nhật Nhóm ' + g.tenNhom;
  const grpClub = document.getElementById('grpMaCLB');
  if (grpClub) { grpClub.value = g.maCLB; grpClub.disabled = true; }
  document.getElementById('grpMaNhom').value = g.maNhom;
  document.getElementById('grpMaNhom').readOnly = true;
  document.getElementById('grpTenNhom').value = g.tenNhom;
  document.getElementById('grpTruongNhom').value = g.truongNhom || '';
  document.getElementById('grpMoTa').value = g.moTa || '';
  document.getElementById('grpTrangThai').value = g.trangThai || 'HOAT_DONG';
  document.getElementById('groupModal').classList.add('show');
}

async function submitGroupModal() {
  const res = await apiCall('saveGroup', {
    maCLB: document.getElementById('grpMaCLB').value,
    maNhom: document.getElementById('grpMaNhom').value.trim(),
    tenNhom: document.getElementById('grpTenNhom').value.trim(),
    truongNhom: document.getElementById('grpTruongNhom').value.trim(),
    moTa: document.getElementById('grpMoTa').value.trim(),
    trangThai: document.getElementById('grpTrangThai').value
  });
  showToast(res.message);
  if (res.ok) {
    STATE.groups = res.groups;
    rebuildFastIndexes();
    rebuildDropdownsAndDatalists();
    closeModal('groupModal');
    markAllTabsDirty();
    renderTabIfDirty('tabMembers');
  }
}

async function removeGroup(maNhom, maCLB) {
  const ok = await openConfirmModal('Xóa nhóm ' + maNhom + '?');
  if (!ok) return;
  const res = await apiCall('deleteGroup', { maNhom, maCLB });
  showToast(res.message);
  if (res.ok) {
    STATE.groups = res.groups;
    rebuildFastIndexes();
    rebuildDropdownsAndDatalists();
    markAllTabsDirty();
    renderTabIfDirty('tabMembers');
  }
}

function getClubsForMaTV(maTV) {
  const key = String(maTV || '').trim().toUpperCase();
  if (!key) return [];
  return (STATE.members || []).filter(m => String(m.maTV || '').trim().toUpperCase() === key);
}

function renderMembersTable() {
  const q = (document.getElementById('filterMemSearch')?.value || '').trim().toLowerCase();
  const grp = document.getElementById('filterMemGroup')?.value || 'ALL';
  const st = document.getElementById('filterMemStatus')?.value || 'ALL';
  const canEdit = STATE.user && ['admin', 'thu_quy', 'truong_nhom'].includes(STATE.user.vaiTro);
  const canDel = STATE.user && ['admin', 'thu_quy'].includes(STATE.user.vaiTro);

  const clubCountMap = {};
  (STATE.members || []).forEach(m => {
    const k = String(m.maTV || '').trim().toUpperCase();
    if (!k) return;
    if (!clubCountMap[k]) clubCountMap[k] = new Set();
    clubCountMap[k].add(m.maCLB);
  });

  const filtered = getScopedItems(STATE.members).filter(m => {
    if (grp !== 'ALL' && m.maNhom !== grp) return false;
    if (st !== 'ALL' && m.trangThai !== st) return false;
    if (q) {
      const hay = [m.maTV, m.hoTen, m.email, m.soDienThoai, m.chucVu, clubNameByCode(m.maCLB), groupNameByCode(m.maNhom, m.maCLB)].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const tbody = document.getElementById('membersTableBody');
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;color:var(--muted);padding:18px;">Chưa có thành viên nào khớp bộ lọc.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map(m => {
    const k = String(m.maTV || '').trim().toUpperCase();
    const clubCnt = clubCountMap[k] ? clubCountMap[k].size : 1;
    return `
      <tr>
        <td>${clubPillHtml(m.maCLB)}</td>
        <td>
          <strong>${esc(m.maTV)}</strong>
          ${clubCnt > 1 ? `<div style="margin-top:2px;"><span class="badge badge-paid" style="font-size:10.5px;">🔗 ${clubCnt} CLB</span></div>` : ''}
        </td>
        <td style="font-weight:600;">${esc(m.hoTen)}</td>
        <td><span class="badge badge-group">${esc(groupNameByCode(m.maNhom, m.maCLB))}</span></td>
        <td>${esc(m.chucVu || 'Thành viên')}</td>
        <td style="font-size:12px;">${esc(m.email || '-')}</td>
        <td>${esc(m.soDienThoai || '-')}</td>
        <td><span class="badge ${m.trangThai === 'DANG_HOAT_DONG' ? 'badge-paid' : 'badge-unpaid'}">${m.trangThai === 'DANG_HOAT_DONG' ? 'Hoạt động' : 'Tạm nghỉ'}</span></td>
        <td style="white-space:nowrap;">
          ${canEdit ? `<button type="button" class="btn btn-outline btn-sm" onclick="editMember('${esc(m.maTV)}', '${esc(m.maCLB)}')">Sửa / +CLB</button> ` : ''}
          ${canDel ? `<button type="button" class="btn btn-danger btn-sm" onclick="removeMember('${esc(m.maTV)}', '${esc(m.maCLB)}')">Xóa</button>` : ''}
        </td>
      </tr>
    `;
  }).join('');
}

function renderMemberModalClubAssignList(existingByClub, defaultCheckClub) {
  const wrap = document.getElementById('memClubsAssignList');
  if (!wrap) return;
  const clubs = (STATE.clubs || []).filter(c => c.trangThai !== 'TAM_NGUNG');
  if (!clubs.length) {
    wrap.innerHTML = '<div style="font-size:12.5px;color:var(--muted);">Chưa có Câu lạc bộ nào đang hoạt động.</div>';
    return;
  }

  wrap.innerHTML = clubs.map(c => {
    const existing = existingByClub && existingByClub[c.maCLB];
    const isChecked = Boolean(existing) || (!Object.keys(existingByClub || {}).length && c.maCLB === defaultCheckClub);
    const groups = (STATE.groups || []).filter(g => g.maCLB === c.maCLB && g.trangThai === 'HOAT_DONG');
    const selectedGroup = existing ? existing.maNhom : (groups[0] ? groups[0].maNhom : '');
    const chucVu = existing ? (existing.chucVu || 'Thành viên') : 'Thành viên';
    const groupOptions = groups.length
      ? groups.map(g => `<option value="${esc(g.maNhom)}" ${g.maNhom === selectedGroup ? 'selected' : ''}>${esc(g.tenNhom)}</option>`).join('')
      : '<option value="">(Chưa có nhóm)</option>';

    return `
      <div class="mem-club-row" data-club="${esc(c.maCLB)}" style="display:grid;grid-template-columns:minmax(160px,1.2fr) minmax(130px,1fr) minmax(120px,0.9fr);gap:8px;align-items:center;padding:8px 10px;border-radius:8px;border:1px solid ${isChecked ? '#0f766e' : 'var(--border)'};background:${isChecked ? '#f0fdfa' : '#fff'};">
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;font-weight:600;margin:0;">
          <input type="checkbox" class="mem-club-chk" value="${esc(c.maCLB)}" ${isChecked ? 'checked' : ''} onchange="onMemClubRowToggle(this)">
          <span>${esc(c.tenCLB)}</span>
        </label>
        <select class="form-control mem-club-group" style="padding:5px 8px;font-size:12.5px;" ${isChecked ? '' : 'disabled'}>
          ${groupOptions}
        </select>
        <input type="text" class="form-control mem-club-role" value="${esc(chucVu)}" placeholder="Chức vụ" style="padding:5px 8px;font-size:12.5px;" ${isChecked ? '' : 'disabled'}>
      </div>
    `;
  }).join('');
}

function onMemClubRowToggle(cb) {
  const row = cb.closest('.mem-club-row');
  if (!row) return;
  const checked = cb.checked;
  row.style.borderColor = checked ? '#0f766e' : 'var(--border)';
  row.style.background = checked ? '#f0fdfa' : '#fff';
  row.querySelectorAll('.mem-club-group, .mem-club-role').forEach(el => { el.disabled = !checked; });
}

function onMemberModalMaTvInput() {
  const maTV = document.getElementById('memMaTV').value.trim().toUpperCase();
  const hint = document.getElementById('memExistingClubsHint');
  const existingList = getClubsForMaTV(maTV);
  if (!existingList.length) {
    if (hint) { hint.style.display = 'none'; hint.textContent = ''; }
    return;
  }
  const first = existingList[0];
  if (!document.getElementById('memHoTen').value.trim()) document.getElementById('memHoTen').value = first.hoTen || '';
  if (!document.getElementById('memEmail').value.trim()) document.getElementById('memEmail').value = first.email || '';
  if (!document.getElementById('memSdt').value.trim()) document.getElementById('memSdt').value = first.soDienThoai || '';

  const byClub = {};
  existingList.forEach(item => { byClub[item.maCLB] = item; });
  renderMemberModalClubAssignList(byClub, getDefaultActiveClubCode());

  if (hint) {
    hint.style.display = 'block';
    hint.innerHTML = `ℹ️ Sinh viên <strong>${esc(first.hoTen)}</strong> (${esc(maTV)}) hiện đang tham gia <strong>${existingList.length} CLB</strong>: ${existingList.map(x => esc(clubNameByCode(x.maCLB))).join(', ')}. Bạn có thể tích chọn thêm CLB mới ở bên dưới.`;
  }
}

function openMemberModal() {
  document.getElementById('memberModalTitle').textContent = 'Thêm Thành Viên Mới (Hỗ trợ nhiều CLB)';
  ['memMaTV', 'memHoTen', 'memEmail', 'memSdt', 'memGhiChu'].forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('memMaTV').readOnly = false;
  document.getElementById('memTrangThai').value = 'DANG_HOAT_DONG';
  const hint = document.getElementById('memExistingClubsHint');
  if (hint) { hint.style.display = 'none'; hint.textContent = ''; }
  renderMemberModalClubAssignList({}, getDefaultActiveClubCode());
  document.getElementById('memberModal').classList.add('show');
}

function editMember(maTV, maCLB) {
  const existingList = getClubsForMaTV(maTV);
  const m = _MEMBER_MAP.get((maCLB ? maCLB + '::' : '') + String(maTV).toUpperCase()) || existingList[0];
  if (!m) return;
  document.getElementById('memberModalTitle').textContent = 'Cập nhật Thành Viên & CLB tham gia — ' + m.hoTen;
  document.getElementById('memMaTV').value = m.maTV;
  document.getElementById('memMaTV').readOnly = true;
  document.getElementById('memHoTen').value = m.hoTen;
  document.getElementById('memEmail').value = m.email || '';
  document.getElementById('memSdt').value = m.soDienThoai || '';
  document.getElementById('memTrangThai').value = m.trangThai || 'DANG_HOAT_DONG';
  document.getElementById('memGhiChu').value = m.ghiChu || '';

  const byClub = {};
  existingList.forEach(item => { byClub[item.maCLB] = item; });
  renderMemberModalClubAssignList(byClub, m.maCLB);

  const hint = document.getElementById('memExistingClubsHint');
  if (hint) {
    hint.style.display = 'block';
    hint.innerHTML = `🔗 Sinh viên đang tham gia <strong>${existingList.length} CLB</strong>: ${existingList.map(x => esc(clubNameByCode(x.maCLB))).join(', ')}. Tích thêm CLB bên dưới để đăng ký sinh viên tham gia nhiều CLB cùng lúc.`;
  }
  document.getElementById('memberModal').classList.add('show');
}

async function submitMemberModal() {
  const maTV = document.getElementById('memMaTV').value.trim();
  const hoTen = document.getElementById('memHoTen').value.trim();
  if (!maTV || !hoTen) return showToast('Vui lòng nhập đầy đủ MSSV và Họ tên.');

  const memberships = [];
  document.querySelectorAll('#memClubsAssignList .mem-club-row').forEach(row => {
    const chk = row.querySelector('.mem-club-chk');
    if (chk && chk.checked) {
      const maCLB = chk.value;
      const maNhom = row.querySelector('.mem-club-group')?.value || '';
      const chucVu = row.querySelector('.mem-club-role')?.value.trim() || 'Thành viên';
      if (maCLB && maNhom) memberships.push({ maCLB, maNhom, chucVu });
    }
  });
  if (!memberships.length) return showToast('Vui lòng tích chọn ít nhất 1 Câu lạc bộ có Nhóm / Ban hợp lệ.');

  const btn = document.getElementById('btnSaveMemberModal');
  if (btn) btn.disabled = true;
  try {
    const res = await apiCall('saveMemberMultiClub', {
      maTV,
      hoTen,
      email: document.getElementById('memEmail').value.trim(),
      soDienThoai: document.getElementById('memSdt').value.trim(),
      trangThai: document.getElementById('memTrangThai').value,
      ghiChu: document.getElementById('memGhiChu').value.trim(),
      memberships
    });
    showToast(res.message);
    if (res.ok) {
      STATE.members = res.members;
      rebuildFastIndexes();
      rebuildDropdownsAndDatalists();
      closeModal('memberModal');
      markAllTabsDirty();
      renderTabIfDirty('tabMembers');
    }
  } catch (err) {
    showToast('Lỗi lưu thành viên: ' + (err.message || err));
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function removeMember(maTV, maCLB) {
  const ok = await openConfirmModal(`Xóa sinh viên ${maTV} khỏi CLB ${clubNameByCode(maCLB)}? (Không ảnh hưởng đến các CLB khác mà sinh viên này đang tham gia)`);
  if (!ok) return;
  const res = await apiCall('deleteMember', { maTV, maCLB });
  showToast(res.message);
  if (res.ok) {
    STATE.members = res.members;
    rebuildFastIndexes();
    rebuildDropdownsAndDatalists();
    markAllTabsDirty();
    renderTabIfDirty('tabMembers');
  }
}

function toggleMemberImportBox() {
  document.getElementById('memberImportBox').classList.toggle('hidden');
}

function fillSampleMemberImport() {
  document.getElementById('memberImportTextarea').value = [
    'TV005\tHoàng Gia Bảo\tCHUYEN_MON\tgiabao@clb.local\t0901000005\tThành viên',
    'TV006\tĐỗ Ngọc Hân\tTRUYEN_THONG\tngochan@clb.local\t0901000006\tThiết kế'
  ].join('\n');
}

async function submitMemberImportBatch() {
  const raw = document.getElementById('memberImportTextarea').value.trim();
  if (!raw) return showToast('Vui lòng dán danh sách thành viên.');
  const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const items = [];
  lines.forEach((line, idx) => {
    const cols = line.includes('\t') ? line.split('\t') : line.split(/[,;|]/);
    const maTV = (cols[0] || '').trim();
    if (idx === 0 && maTV.toLowerCase().includes('ma')) return;
    if (!maTV || !cols[1]) return;
    items.push({
      maTV,
      hoTen: (cols[1] || '').trim(),
      maNhom: (cols[2] || '').trim(),
      email: (cols[3] || '').trim(),
      soDienThoai: (cols[4] || '').trim(),
      chucVu: (cols[5] || '').trim() || 'Thành viên'
    });
  });
  if (!items.length) return showToast('Không đọc được dòng dữ liệu hợp lệ.');

  const maCLB = document.getElementById('memberImportClub')?.value || getDefaultActiveClubCode();
  const res = await apiCall('importMembersBatch', { maCLB, items });
  showToast(res.message);
  if (res.ok) {
    STATE.members = res.members;
    document.getElementById('memberImportTextarea').value = '';
    document.getElementById('memberImportBox').classList.add('hidden');
    rebuildFastIndexes();
    rebuildDropdownsAndDatalists();
    markAllTabsDirty();
    renderTabIfDirty('tabMembers');
  }
}

/* ================= TAB 5: LỊCH SỬ THANH TOÁN ================= */

function renderPaymentHistory() {
  const list = STATE.paymentHistory || [];
  const actorSel = document.getElementById('filterPayHistActor');
  if (actorSel) {
    const prev = actorSel.value || 'ALL';
    const actors = Array.from(new Set(list.map(x => x.nguoiXacNhan).filter(Boolean)));
    actorSel.innerHTML = '<option value="ALL">-- Tất cả người xác nhận --</option>' +
      actors.map(a => `<option value="${esc(a)}" ${a === prev ? 'selected' : ''}>${esc(a)}</option>`).join('');
  }

  let sumAll = 0, sumClub = 0, sumParty = 0;
  list.forEach(x => {
    const amt = Number(x.soTien) || 0;
    sumAll += amt;
    if (x.loaiQuy === 'LIEN_HOAN') sumParty += amt;
    else sumClub += amt;
  });

  document.getElementById('payHistStatsGrid').innerHTML = `
    <div class="fund-card total">
      <div class="fund-card-head"><span class="fund-card-title" style="color:var(--success);">TỔNG ĐÃ GẠCH NỢ</span><span class="badge badge-paid">${list.length} lượt</span></div>
      <div class="fund-card-amount" style="color:var(--success);">${formatMoney(sumAll)}</div>
    </div>
    <div class="fund-card club">
      <div class="fund-card-head"><span class="fund-card-title" style="color:var(--club);">💼 QUỸ CLB ĐÃ THU</span></div>
      <div class="fund-card-amount" style="color:var(--club);">${formatMoney(sumClub)}</div>
    </div>
    <div class="fund-card party">
      <div class="fund-card-head"><span class="fund-card-title" style="color:var(--party);">🎉 LIÊN HOAN ĐÃ THU</span></div>
      <div class="fund-card-amount" style="color:var(--party);">${formatMoney(sumParty)}</div>
    </div>
  `;

  const q = (document.getElementById('filterPayHistSearch')?.value || '').trim().toLowerCase();
  const fundFilter = document.getElementById('filterPayHistFundType')?.value || 'ALL';
  const actorFilter = actorSel ? actorSel.value : 'ALL';

  const filtered = list.filter(x => {
    if (fundFilter !== 'ALL' && x.loaiQuy !== fundFilter) return false;
    if (actorFilter !== 'ALL' && x.nguoiXacNhan !== actorFilter) return false;
    if (q) {
      const hay = [x.maLichSu, x.maPhieu, x.tenDot, x.maTV, x.hoTen, x.nguoiXacNhan].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const tbody = document.getElementById('payHistTableBody');
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;color:var(--muted);padding:18px;">Chưa có lịch sử thanh toán.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.slice(0, 300).map(x => `
    <tr>
      <td><strong>${esc(x.maLichSu)}</strong></td>
      <td style="font-size:12px;">${esc(x.thoiGianThanhToan)}</td>
      <td><strong style="color:var(--primary);">${esc(x.maPhieu)}</strong></td>
      <td>${fundBadgeHtml(x.loaiQuy)} <div style="font-size:11.5px;color:var(--muted);margin-top:2px;">${esc(x.tenDot)}</div></td>
      <td><strong>${esc(x.hoTen)}</strong> <div style="font-size:11px;color:var(--muted);">${esc(x.maTV || '-')}</div></td>
      <td><span class="badge badge-group">${esc(groupNameByCode(x.maNhom))}</span></td>
      <td style="font-weight:700;color:var(--success);white-space:nowrap;">${formatMoney(x.soTien)}</td>
      <td><span class="badge ${String(x.kenhGachNo).startsWith('BANKOPENAPI') ? 'badge-teal' : 'badge-club'}">${String(x.kenhGachNo).startsWith('BANKOPENAPI') ? '⚡ BankOpenAPI' : '👤 Thủ công'}</span></td>
      <td style="font-size:12px;">${esc(x.nguoiXacNhan || '-')}</td>
      <td style="font-size:12px;color:var(--muted);">${esc(x.maThamChieuNH || '-')}</td>
    </tr>
  `).join('');
}

function exportPaymentHistoryExcel() {
  const list = STATE.paymentHistory || [];
  if (!list.length) return showToast('Chưa có lịch sử thanh toán để xuất.');
  let total = 0;
  const rowsHtml = list.map((x, idx) => {
    const amt = Number(x.soTien) || 0;
    total += amt;
    return `<tr>
      <td>${idx + 1}</td><td>${esc(x.maLichSu)}</td><td>${esc(x.thoiGianThanhToan)}</td><td>${esc(x.maPhieu)}</td>
      <td>${esc(FUND_NAMES[x.loaiQuy] || x.loaiQuy)}</td><td>${esc(x.tenDot)}</td><td>${esc(x.maTV)}</td><td>${esc(x.hoTen)}</td>
      <td>${esc(groupNameByCode(x.maNhom))}</td><td style="mso-number-format:'#,##0';">${amt}</td><td>${esc(x.nguoiXacNhan)}</td>
    </tr>`;
  }).join('');

  const doc = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
    <head><meta charset="UTF-8"><style>table{border-collapse:collapse;}th,td{border:1px solid #334155;padding:5px 8px;font-family:Arial;font-size:10.5pt;}th{background:#dcfce7;font-weight:bold;}</style></head>
    <body><table>
      <thead><tr><th>STT</th><th>Mã LS</th><th>Thời gian</th><th>Mã phiếu</th><th>Loại quỹ</th><th>Đợt thu</th><th>Mã TV</th><th>Họ tên</th><th>Nhóm</th><th>Số tiền</th><th>Người xác nhận</th></tr></thead>
      <tbody>${rowsHtml}<tr style="font-weight:bold;"><td colspan="9" style="text-align:right;">TỔNG CỘNG:</td><td style="mso-number-format:'#,##0';">${total}</td><td></td></tr></tbody>
    </table></body></html>`;

  const blob = new Blob(['\uFEFF' + doc], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `Lich_Su_Thanh_Toan_CLB_${todayIso()}.xls`;
  a.click();
}

/* ================= CỔNG VIETQR CÔNG KHAI & MODAL QR ================= */

function stopQrPolling() {
  if (_qrPollTimer) { clearInterval(_qrPollTimer); _qrPollTimer = null; }
}

function renderQrSvgFromPayload(payloadStr) {
  if (!payloadStr) return '<div style="padding:16px;color:var(--danger);">Thiếu dữ liệu VietQR</div>';
  if (typeof qrcode === 'function') {
    const qr = qrcode(0, 'M');
    qr.addData(payloadStr);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }
  return `<code>${esc(payloadStr)}</code>`;
}

function copyTextValue(val, label) {
  const text = String(val || '').trim();
  if (!text) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => showToast(`Đã sao chép ${label}: ${text}`)).catch(() => {});
  }
}

function buildQrPaymentCardHtml(qrData, containerId) {
  const svgHtml = renderQrSvgFromPayload(qrData.qrPayload);
  return `
    <div style="text-align:center;">
      <div style="font-size:13.5px;font-weight:700;color:var(--primary);margin-bottom:4px;">
        QUÉT MÃ VIETQR — ${esc(qrData.maPhieu)}
      </div>
      <div style="font-size:12px;color:var(--muted);margin-bottom:8px;">
        ${esc(qrData.tenLoaiQuy)} • ${esc(qrData.tenDot)}
      </div>
      <div class="qr-svg-wrap">${svgHtml}</div>
    </div>
    <div style="margin-top:12px;background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:8px 12px;">
      <div class="copy-row"><span>Ngân hàng: <strong>${esc(qrData.bankName)}</strong></span></div>
      <div class="copy-row">
        <span>Số tài khoản: <strong style="color:var(--primary);">${esc(qrData.accountNumber)}</strong></span>
        <button type="button" class="btn btn-outline btn-sm" onclick="copyTextValue('${esc(qrData.accountNumber)}', 'STK')">Chép</button>
      </div>
      <div class="copy-row"><span>Chủ TK: <strong>${esc(qrData.accountName)}</strong></span></div>
      <div class="copy-row">
        <span>Số tiền: <strong style="color:#b91c1c;font-size:14px;">${formatMoney(qrData.amount)}</strong></span>
        <button type="button" class="btn btn-outline btn-sm" onclick="copyTextValue('${qrData.amount}', 'Số tiền')">Chép</button>
      </div>
      <div class="copy-row">
        <span>Nội dung CK: <strong style="color:#0f766e;background:#ccfbf1;padding:2px 6px;border-radius:4px;">${esc(qrData.transferContent)}</strong></span>
        <button type="button" class="btn btn-outline btn-sm" onclick="copyTextValue('${esc(qrData.transferContent)}', 'Nội dung CK')">Chép</button>
      </div>
    </div>
    <div style="margin-top:10px;">
      <button type="button" class="btn btn-success btn-sm" style="width:100%;justify-content:center;" onclick="checkInvoiceAutoPaidNow('${esc(qrData.maPhieu)}', '${containerId}')">
        🔄 Tôi đã chuyển khoản — Kiểm tra trạng thái
      </button>
    </div>
  `;
}

async function loadMemberInvoiceQr(maPhieu, containerId) {
  stopQrPolling();
  const box = document.getElementById(containerId);
  if (!box) return;
  box.classList.remove('hidden');
  box.innerHTML = '<div style="padding:14px;text-align:center;color:var(--muted);font-size:13px;">Đang tạo mã VietQR...</div>';

  try {
    const res = await apiCall('publicGetInvoiceQr', { maPhieu });
    if (!res.ok) {
      box.innerHTML = `<div style="padding:12px;color:var(--danger);">${esc(res.message)}</div>`;
      return;
    }
    if (res.alreadyPaid) {
      box.innerHTML = `<div style="padding:14px;background:#f0fdf4;border:1px solid #86efac;border-radius:8px;color:#166534;font-weight:700;text-align:center;">✅ ${esc(res.message)}</div>`;
      return;
    }
    box.innerHTML = buildQrPaymentCardHtml(res, containerId);
    _qrPollTimer = setInterval(() => checkInvoiceAutoPaidNow(maPhieu, containerId, true), 10000);
  } catch (err) {
    box.innerHTML = `<div style="padding:12px;color:var(--danger);">Lỗi tạo QR: ${esc(err.message || err)}</div>`;
  }
}

async function checkInvoiceAutoPaidNow(maPhieu, containerId, silent = false) {
  try {
    const res = await apiCall('publicCheckInvoicePaid', { maPhieu });
    if (res.ok && res.paid) {
      stopQrPolling();
      const box = document.getElementById(containerId);
      if (box) {
        box.innerHTML = `<div style="padding:16px;background:#ecfdf5;border:2px solid #10b981;border-radius:10px;text-align:center;color:#047857;font-weight:700;">✅ ĐÃ THANH TOÁN THÀNH CÔNG PHIẾU ${esc(res.maPhieu)}!</div>`;
      }
      if (STATE.token) await refreshAllData(true);
      showToast(res.message);
    } else if (!silent) {
      showToast(res.message);
    }
  } catch (e) {}
}

function openAdminInvoiceQrModal(maPhieu) {
  document.getElementById('qrModalTitle').textContent = 'Mã VietQR Phiếu ' + maPhieu;
  document.getElementById('invoiceQrModal').classList.add('show');
  loadMemberInvoiceQr(maPhieu, 'qrModalBody');
}

function closeInvoiceQrModal() {
  stopQrPolling();
  closeModal('invoiceQrModal');
}

/* ================= TAB 6: CÀI ĐẶT, PHÂN QUYỀN & BẢO MẬT ================= */

function populateSettingsForm() {
  SETTING_KEYS.forEach(k => {
    const el = document.getElementById('set_' + k);
    if (el) el.value = STATE.settings[k] ?? '';
  });
  const whEl = document.getElementById('uiBoaWebhookUrl');
  if (whEl) whEl.value = STATE.webhookUrl || '';
  const badge = document.getElementById('boaKeyStatusBadge');
  if (badge) {
    badge.textContent = (STATE.bankOpenApiMeta && STATE.bankOpenApiMeta.hasApiKey)
      ? `Đã lưu: ${STATE.bankOpenApiMeta.maskedApiKey}`
      : 'Chưa lưu';
  }
  const keyIn = document.getElementById('boaApiKeyInput');
  if (keyIn) keyIn.value = '';
}

function onSelectBankBinChange() {
  const sel = document.getElementById('set_NGAN_HANG_BIN');
  const opt = sel.options[sel.selectedIndex];
  if (opt && opt.dataset.name) document.getElementById('set_NGAN_HANG_TEN').value = opt.dataset.name;
}

function fillCurrentWebAppPaymentLink() {
  const cur = (document.getElementById('set_LINK_THANH_TOAN')?.value || '').trim();
  if (!cur) {
    showToast('Vui lòng dán link GitHub Pages của cổng tra cứu sinh viên (VD: https://username.github.io/tra-cuu-quy-clb/).');
    return;
  }
  try {
    const u = new URL(cur);
    showToast('Link cổng tra cứu hợp lệ: ' + u.href);
  } catch (e) {
    showToast('Link chưa đúng định dạng https://...');
  }
}

async function testBankOpenApiConnectionUi() {
  const res = await apiCall('testBankOpenApiConnection', {
    apiKey: document.getElementById('boaApiKeyInput').value.trim(),
    baseUrl: document.getElementById('set_BANKOPENAPI_BASE_URL').value.trim()
  });
  showToast(res.message);
}

async function saveAppSettings() {
  const payload = {};
  SETTING_KEYS.forEach(k => {
    const el = document.getElementById('set_' + k);
    if (el) payload[k] = el.value;
  });
  const apiKeyIn = document.getElementById('boaApiKeyInput').value.trim();
  if (apiKeyIn) payload.BANKOPENAPI_API_KEY_INPUT = apiKeyIn;

  const res = await apiCall('saveSettings', payload);
  showToast(res.message);
  if (res.ok) {
    STATE.settings = res.settings;
    if (res.bankOpenApiMeta) STATE.bankOpenApiMeta = res.bankOpenApiMeta;
    applyRoleUI();
    populateSettingsForm();
  }
}

function updateAdminApiCardUi() {
  const isAdmin = STATE.user && STATE.user.vaiTro === 'admin';
  const card = document.getElementById('adminBackendApiCard');
  if (!card) return;
  card.classList.toggle('hidden', !isAdmin);
  if (!isAdmin) return;
  const curUrl = getEffectiveGasApiUrl();
  const inp = document.getElementById('inpAdminGasExecUrl');
  if (inp && !inp.value) inp.value = curUrl;
  const badge = document.getElementById('uiAdminApiBadge');
  if (badge) {
    if (isGasEnv()) { badge.className = 'badge badge-paid'; badge.textContent = '🟢 Chạy trực tiếp trên Apps Script'; }
    else if (curUrl) { badge.className = 'badge badge-paid'; badge.textContent = '🟢 Đã kết nối Backend API'; }
    else { badge.className = 'badge badge-unpaid'; badge.textContent = '🟠 Chưa gắn link /exec'; }
  }
}

async function adminSaveAndTestGasUrl() {
  const inp = document.getElementById('inpAdminGasExecUrl');
  const msg = document.getElementById('uiAdminApiLatencyMsg');
  const raw = (inp ? inp.value : '').trim().split('?')[0];
  if (!isDirectGasExecUrl(raw)) {
    return showToast('URL không hợp lệ. Phải có dạng https://script.google.com/macros/s/.../exec');
  }
  safeStorageSet(ADMIN_GAS_URL_KEY, raw);
  updateAdminApiCardUi();
  if (STATE.token === 'BOOTSTRAP_ADMIN_LOCAL') {
    showToast('Đã lưu URL API! Đang chuyển ra màn hình đăng nhập để kết nối Google Sheets...');
    setTimeout(() => logout(true), 1000);
    return;
  }
  const t0 = Date.now();
  try {
    const res = await apiCall('adminPing', {});
    if (res && res.ok) {
      if (msg) msg.textContent = `✅ Kết nối thành công (${Date.now() - t0} ms)!`;
      showToast('Kết nối API thành công!');
      await refreshAllData(true);
    }
  } catch (err) {
    if (msg) msg.textContent = '❌ Lỗi kết nối: ' + (err.message || err);
  }
}

function adminDownloadEmbeddedAppJs() {
  const targetUrl = (document.getElementById('inpAdminGasExecUrl').value.trim() || getEffectiveGasApiUrl()).split('?')[0];
  if (!isDirectGasExecUrl(targetUrl)) return showToast('Hãy nhập link /exec hợp lệ trước.');
  window.__EXPORT_SELF_APP_JS__(targetUrl);
}

function renderUsers() {
  const tbody = document.getElementById('usersTableBody');
  if (!tbody) return;
  tbody.innerHTML = (STATE.users || []).map(u => `
    <tr>
      <td><strong>${esc(u.email)}</strong></td>
      <td>${esc(u.hoTen)}</td>
      <td><span class="badge badge-club">${esc(ROLE_NAMES[u.vaiTro] || u.vaiTro)}</span></td>
      <td><span class="club-pill">${esc(u.maCLB === 'ALL' ? 'Tất cả CLB' : (u.maCLB || 'Tất cả CLB'))}</span></td>
      <td><span class="badge ${u.trangThai === 'HOAT_DONG' ? 'badge-paid' : 'badge-unpaid'}">${u.trangThai === 'HOAT_DONG' ? 'Hoạt động' : 'Khóa'}</span></td>
      <td>${esc(u.ngayTao)}</td>
      <td>
        <button type="button" class="btn btn-outline btn-sm" onclick="fillUserForm('${esc(u.email)}')">Sửa</button>
        <button type="button" class="btn btn-danger btn-sm" onclick="removeUser('${esc(u.email)}')">Xóa</button>
      </td>
    </tr>
  `).join('');
}

function fillUserForm(email) {
  const u = (STATE.users || []).find(x => x.email === email);
  if (!u) return;
  document.getElementById('usrEmail').value = u.email;
  document.getElementById('usrHoTen').value = u.hoTen;
  document.getElementById('usrVaiTro').value = u.vaiTro;
  document.getElementById('usrMaCLB').value = u.maCLB || 'ALL';
  document.getElementById('usrTrangThai').value = u.trangThai;
  document.getElementById('usrMatKhau').value = '';
}

function clearUserForm() {
  ['usrEmail', 'usrHoTen', 'usrMatKhau'].forEach(id => { document.getElementById(id).value = ''; });
  const cEl = document.getElementById('usrMaCLB');
  if (cEl) cEl.value = 'ALL';
}

async function saveUserAccount() {
  const res = await apiCall('saveUser', {
    email: document.getElementById('usrEmail').value.trim(),
    hoTen: document.getElementById('usrHoTen').value.trim(),
    vaiTro: document.getElementById('usrVaiTro').value,
    maCLB: document.getElementById('usrMaCLB').value.trim() || 'ALL',
    matKhau: document.getElementById('usrMatKhau').value.trim(),
    trangThai: document.getElementById('usrTrangThai').value
  });
  showToast(res.message);
  if (res.ok) {
    STATE.users = res.users;
    clearUserForm();
    renderUsers();
  }
}

async function removeUser(email) {
  const ok = await openConfirmModal('Xóa tài khoản ' + email + '?');
  if (!ok) return;
  const res = await apiCall('deleteUser', { email });
  showToast(res.message);
  if (res.ok) {
    STATE.users = res.users;
    renderUsers();
  }
}

function renderSecurityCenterPanel() {
  const tb = document.getElementById('tbSecurityAuditLogs');
  if (!tb) return;
  const logs = STATE.securityAuditLogs || [];
  if (!logs.length) {
    tb.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--muted);">Chưa có sự kiện an ninh.</td></tr>';
    return;
  }
  tb.innerHTML = logs.map(r => `
    <tr>
      <td style="font-size:12px;white-space:nowrap;">${esc(r.thoiGian)}</td>
      <td><span class="badge ${/FAIL|LOCK|ROTATE/i.test(r.suKien) ? 'badge-unpaid' : 'badge-paid'}">${esc(r.suKien)}</span></td>
      <td style="font-size:12px;">${esc(r.taiKhoan || '-')}</td>
      <td style="font-size:12px;">${esc(r.diaChiIp || '-')}</td>
      <td style="font-size:12px;">${esc(r.chiTiet)}</td>
    </tr>
  `).join('');
}

function openChangePasswordModal() {
  ['inpCurPass', 'inpNewPass', 'inpNewPassConfirm'].forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('changePasswordModal').classList.add('show');
}

async function submitChangeMyPassword() {
  const currentPassword = document.getElementById('inpCurPass').value;
  const newPassword = document.getElementById('inpNewPass').value;
  const confirmPw = document.getElementById('inpNewPassConfirm').value;
  if (!currentPassword || !newPassword) return showToast('Nhập mật khẩu hiện tại và mật khẩu mới.');
  if (newPassword !== confirmPw) return showToast('Xác nhận mật khẩu mới không khớp.');
  const res = await apiCall('changeMyPassword', { currentPassword, newPassword });
  showToast(res.message);
  if (res.ok) {
    if (res.newToken) {
      STATE.token = res.newToken;
      safeStorageSet(TOKEN_KEY, res.newToken);
    }
    closeModal('changePasswordModal');
  }
}

async function adminUnlockBruteForceUi() {
  const res = await apiCall('unlockLoginLocks', {});
  showToast(res.message);
}

async function forceRotateSessionSecret() {
  const ok = await openConfirmModal('Đăng xuất bắt buộc mọi thiết bị khác ngay lập tức?');
  if (!ok) return;
  const res = await apiCall('rotateSessionSecret', {});
  showToast(res.message);
  if (res.ok && res.newToken) {
    STATE.token = res.newToken;
    safeStorageSet(TOKEN_KEY, res.newToken);
  }
}
