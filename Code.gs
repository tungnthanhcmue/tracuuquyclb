/**
 * HỆ THỐNG QUẢN LÝ THU QUỸ CÂU LẠC BỘ & THU TIỀN LIÊN HOAN (V1.0 DIRECT TURBO)
 * Kiến trúc: Google Apps Script Backend API + Google Sheets Database (Kết nối trực tiếp không chặn)
 * Chức năng chính:
 * - Chỉ tập trung 2 loại quỹ: Quỹ Câu Lạc Bộ (QUY_CLB) & Tiền Liên Hoan (LIEN_HOAN)
 * - Tạo đợt thu mới & tích chọn từng nhóm cần thu -> tự động sinh phiếu thu cho thành viên thuộc nhóm đã chọn
 * - Thống kê chi tiết từng loại quỹ (Quỹ CLB / Tiền Liên Hoan), theo từng đợt thu và theo từng nhóm
 * - Xác nhận thanh toán lẻ / hàng loạt, lịch sử thanh toán, tạo mã VietQR EMVCo chuẩn NAPAS
 * - Tích hợp gửi Email đề nghị thanh toán & gạch nợ tự động qua BankOpenAPI.com
 * - Bảo mật: PBKDF2-HMAC-SHA256, chống Brute-force, phiên ký số CacheService, phân quyền RBAC, chống Formula Injection
 */

const SHEETS = {
  CLUBS: 'CauLacBo',
  USERS: 'Users',
  GROUPS: 'NhomCLB',
  MEMBERS: 'ThanhVien',
  CAMPAIGNS: 'DotThu',
  RECEIPTS: 'PhieuThu',
  PAYMENT_HISTORY: 'LichSuThanhToan',
  WEBHOOK_EVENTS: '_WebhookEvents',
  SECURITY_LOGS: '_SecurityAuditLog',
  SETTINGS: 'CaiDat',
  EMAIL_LOGS: 'LogEmail'
};

const DEFAULT_CLUB_CODE = 'CLB_MAC_DINH';

const FUND_TYPES = {
  QUY_CLB: 'Quỹ Câu Lạc Bộ',
  LIEN_HOAN: 'Tiền Liên Hoan'
};

const ROLE_LABELS = {
  admin: 'Admin / Chủ nhiệm',
  thu_quy: 'Thủ quỹ',
  truong_nhom: 'Trưởng nhóm',
  cong_tac_vien: 'Cộng tác viên thu'
};

/* ================= MENU GOOGLE SHEETS & TRIGGERS ================= */

function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('💰 Quỹ CLB & Liên Hoan')
      .addItem('⚙️ Khởi tạo / Kiểm tra cấu trúc bảng', 'setupDatabase')
      .addItem('🔄 Đối soát gạch nợ BankOpenAPI ngay', 'runManualBankSyncMenu')
      .addItem('⏰ Bật tự động đối soát BankOpenAPI (10 phút/lần)', 'installAutoSyncTrigger')
      .addSeparator()
      .addItem('🔓 Xóa khóa tạm đăng nhập (Mở khóa Brute-force)', 'adminClearAllLoginLocksMenu')
      .addToUi();
  } catch (e) {}
}

function setupDatabase() {
  ensureSheets_();
  const msg = 'Đã khởi tạo hoàn tất cơ sở dữ liệu Quản lý Thu Quỹ CLB & Tiền Liên Hoan!';
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) {}
  return msg;
}

function adminClearAllLoginLocksMenu() {
  ensureSheets_();
  PropertiesService.getScriptProperties().setProperty('CLB_LOCK_EPOCH', String(Date.now()));
  const msg = 'Đã mở khóa toàn bộ các tài khoản bị tạm khóa đăng nhập.';
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) {}
  return msg;
}

function runManualBankSyncMenu() {
  ensureSheets_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const res = syncBankOpenApiPaymentsInternal_(ss, { silent: false });
  const msg = res.message || 'Đã hoàn tất đối soát BankOpenAPI.';
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) {}
  return msg;
}

function scheduledBankSync() {
  ensureSheets_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  try {
    const c = CacheService.getScriptCache();
    if (!c.get('BOA_AUTO_POLL_25S')) {
      c.put('BOA_AUTO_POLL_25S', '1', 25);
      syncBankOpenApiPaymentsInternal_(ss, { silent: true });
    }
  } catch (e) {}
}

function installAutoSyncTrigger() {
  const res = installAutoSyncTrigger_();
  try { SpreadsheetApp.getUi().alert(res.message); } catch (e) {}
  return res.message;
}

function installAutoSyncTrigger_() {
  const triggers = ScriptApp.getProjectTriggers();
  let exists = false;
  for (let i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'scheduledBankSync') {
      exists = true;
      break;
    }
  }
  if (!exists) {
    ScriptApp.newTrigger('scheduledBankSync').timeBased().everyMinutes(10).create();
  }
  return { ok: true, message: 'Đã kích hoạt đối soát gạch nợ tự động mỗi 10 phút.' };
}

/* ================= WEB APP ENTRYPOINTS (DIRECT TURBO API) ================= */

function doGet(e) {
  ensureSheetsFast_();
  const p = (e && e.parameter) ? e.parameter : {};

  if (p.action === 'ping' || p.ping === '1') {
    return ContentService.createTextOutput(JSON.stringify({
      ok: true,
      status: 'ONLINE',
      mode: 'DIRECT_API',
      version: 'V2.0-MultiCLB-Direct-Turbo',
      service: 'Club Fund & Party Fee API',
      serverTime: formatNow_()
    })).setMimeType(ContentService.MimeType.JSON);
  }

  const params = {
    pay: safeStr_(p.pay || p.maPhieu),
    q: safeStr_(p.q || p.maTV),
    clb: normalizeClubCode_(p.clb || p.maCLB)
  };

  let htmlTpl = null;
  try {
    htmlTpl = HtmlService.createHtmlOutputFromFile('Index');
  } catch (e1) {
    try {
      htmlTpl = HtmlService.createHtmlOutputFromFile('index');
    } catch (e2) {
      htmlTpl = null;
    }
  }

  if (htmlTpl) {
    let content = htmlTpl.getContent();
    const bootScript = '<script>window.__GAS_BOOT_PARAMS__ = ' + JSON.stringify(params) + ';</script>';
    content = content.replace('</head>', bootScript + '\n</head>');
    return HtmlService.createHtmlOutput(content)
      .setTitle('Quản Lý Thu Quỹ CLB & Tiền Liên Hoan')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
      .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no');
  }

  const settings = getSettingsMap_(SpreadsheetApp.getActiveSpreadsheet());
  const configuredPortal = safeStr_(settings.LINK_THANH_TOAN);
  if ((params.pay || params.q || params.clb) && configuredPortal && configuredPortal.indexOf('script.google.com') === -1) {
    const sep = configuredPortal.indexOf('?') === -1 ? '?' : '&';
    const qs = [];
    if (params.clb) qs.push('clb=' + encodeURIComponent(params.clb));
    if (params.pay) qs.push('pay=' + encodeURIComponent(params.pay));
    if (params.q) qs.push('q=' + encodeURIComponent(params.q));
    const targetUrl = configuredPortal + sep + qs.join('&');
    const safeHref = targetUrl.replace(/"/g, '&quot;');
    return HtmlService.createHtmlOutput(
      '<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8">' +
      '<meta http-equiv="refresh" content="0;url=' + safeHref + '">' +
      '<title>Đang chuyển tới Cổng Thanh Toán Quỹ CLB...</title></head><body style="font-family:sans-serif;padding:24px;text-align:center;">' +
      '<p>Đang mở cổng tra cứu khoản đóng... <a href="' + safeHref + '">Bấm vào đây nếu không tự chuyển</a>.</p></body></html>'
    ).setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }

  return ContentService.createTextOutput(JSON.stringify({
    ok: true,
    status: 'ONLINE',
    mode: 'DIRECT_API',
    version: 'V2.0-MultiCLB-Direct-Turbo',
    service: 'Club Fund & Party Fee Backend API',
    serverTime: formatNow_(),
    message: 'API Google Apps Script Quản lý Thu Quỹ CLB & Liên Hoan đang hoạt động tốt.'
  })).setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  try {
    const rawBody = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : '{}';
    const req = JSON.parse(rawBody || '{}');
    const urlParams = (e && e.parameter) ? e.parameter : {};

    if (
      urlParams.source === 'bankopenapi' ||
      (req && req.type && (
        String(req.type).indexOf('payment_request.') === 0 ||
        String(req.type).indexOf('transaction.') === 0 ||
        String(req.type).indexOf('bank_account.') === 0 ||
        req.type === 'webhook.test'
      ))
    ) {
      ensureSheetsFast_();
      const whRes = handleBankOpenApiWebhook_(rawBody, req, urlParams);
      return ContentService.createTextOutput(JSON.stringify(whRes))
        .setMimeType(ContentService.MimeType.JSON);
    }

    ensureSheetsFast_();
    const res = callApiInternal_(req, { clientIp: 'direct-web', origin: '' });
    return ContentService.createTextOutput(JSON.stringify(res))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, message: err.message || String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function callApi(req) {
  ensureSheetsFast_();
  return callApiInternal_(req, { clientIp: 'gas-internal', origin: 'script.google.com' });
}

/* ================= ROUTER API TRUNG TÂM ================= */

function callApiInternal_(req, reqCtx) {
  const ctx = reqCtx || { clientIp: 'unknown', origin: '' };
  try {
    assertNoDangerousKeys_(req, 0);
    const action = safeStr_(req && req.action);
    const payload = (req && req.payload && typeof req.payload === 'object') ? req.payload : {};
    const token = safeStr_(req && req.token);

    if (!action) return { ok: false, message: 'Thiếu tham số action.' };

    // Các action công khai (không cần đăng nhập)
    if (action === 'loginPassword') return loginPassword_(payload, ctx);
    if (action === 'requestOtp') return requestOtp_(payload, ctx);
    if (action === 'verifyOtp') return verifyOtp_(payload, ctx);
    if (action === 'publicListClubs') return publicListClubs_(payload, ctx);
    if (action === 'publicLookupInvoices') return publicLookupInvoices_(payload, ctx);
    if (action === 'publicGetInvoiceQr') return publicGetInvoiceQr_(payload, ctx);
    if (action === 'publicCheckInvoicePaid') return publicCheckInvoicePaid_(payload, ctx);

    // Các action yêu cầu phiên đăng nhập hợp lệ
    const authUser = authenticateToken_(token);
    if (!authUser) {
      return { ok: false, code: 'UNAUTHORIZED', message: 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ. Vui lòng đăng nhập lại.' };
    }

    switch (action) {
      case 'logoutSession':
        return logoutSession_(token, authUser, ctx);
      case 'changeMyPassword':
        return changeMyPassword_(authUser, payload, ctx);
      case 'getInitialData':
        return getInitialData_(authUser);
      case 'adminPing':
        requireRoles_(authUser, ['admin']);
        return { ok: true, version: 'V2.0-MultiCLB-Direct-Turbo', serverTime: formatNow_() };

      // Quản lý Câu lạc bộ (Đa CLB)
      case 'saveClub':
        requireRoles_(authUser, ['admin']);
        return saveClub_(authUser, payload);
      case 'deleteClub':
        requireRoles_(authUser, ['admin']);
        return deleteClub_(authUser, payload);

      // Quản lý Nhóm CLB
      case 'saveGroup':
        requireRoles_(authUser, ['admin', 'thu_quy', 'truong_nhom']);
        return saveGroup_(authUser, payload);
      case 'deleteGroup':
        requireRoles_(authUser, ['admin']);
        return deleteGroup_(authUser, payload);

      // Quản lý Thành viên CLB
      case 'saveMember':
        requireRoles_(authUser, ['admin', 'thu_quy', 'truong_nhom']);
        return saveMember_(authUser, payload);
      case 'importMembersBatch':
        requireRoles_(authUser, ['admin', 'thu_quy', 'truong_nhom']);
        return importMembersBatch_(authUser, payload);
      case 'deleteMember':
        requireRoles_(authUser, ['admin', 'thu_quy']);
        return deleteMember_(authUser, payload);

      // Quản lý Đợt thu (Quỹ CLB & Tiền Liên Hoan) + Tích chọn từng nhóm cần thu
      case 'createCampaign':
        requireRoles_(authUser, ['admin', 'thu_quy', 'truong_nhom']);
        return createCampaign_(authUser, payload);
      case 'updateCampaign':
        requireRoles_(authUser, ['admin', 'thu_quy']);
        return updateCampaign_(authUser, payload);
      case 'deleteCampaign':
        requireRoles_(authUser, ['admin']);
        return deleteCampaign_(authUser, payload);
      case 'generateCampaignReceipts':
        requireRoles_(authUser, ['admin', 'thu_quy', 'truong_nhom']);
        return generateCampaignReceipts_(authUser, payload);

      // Quản lý Phiếu thu & Xác nhận thanh toán
      case 'createReceipt':
        requireRoles_(authUser, ['admin', 'thu_quy', 'truong_nhom', 'cong_tac_vien']);
        return createReceipt_(authUser, payload);
      case 'confirmReceiptsPayment':
        return confirmReceiptsPayment_(authUser, payload);
      case 'updateReceiptAmount':
        requireRoles_(authUser, ['admin', 'thu_quy']);
        return updateReceiptAmount_(authUser, payload);
      case 'deleteReceipt':
        requireRoles_(authUser, ['admin', 'thu_quy']);
        return deleteReceipt_(authUser, payload);
      case 'sendPaymentRequestEmails':
        requireRoles_(authUser, ['admin', 'thu_quy']);
        return sendPaymentRequestEmails_(authUser, payload);

      // BankOpenAPI
      case 'testBankOpenApiConnection':
        requireRoles_(authUser, ['admin']);
        return testBankOpenApiConnection_(authUser, payload);
      case 'syncBankOpenApiPayments':
        requireRoles_(authUser, ['admin', 'thu_quy', 'truong_nhom']);
        return syncBankOpenApiPaymentsAction_(authUser, payload);
      case 'installAutoSyncTrigger':
        requireRoles_(authUser, ['admin', 'thu_quy']);
        return installAutoSyncTrigger_();

      // Cài đặt & Bảo mật & Phân quyền
      case 'saveSettings':
        requireRoles_(authUser, ['admin']);
        return saveSettings_(authUser, payload);
      case 'saveUser':
        requireRoles_(authUser, ['admin']);
        return saveUser_(authUser, payload);
      case 'deleteUser':
        requireRoles_(authUser, ['admin']);
        return deleteUser_(authUser, payload);
      case 'rotateSessionSecret':
        requireRoles_(authUser, ['admin']);
        return rotateSessionSecret_(authUser, ctx);
      case 'unlockLoginLocks':
        requireRoles_(authUser, ['admin']);
        return unlockLoginLocksAction_(authUser, ctx);

      default:
        return { ok: false, message: 'Không hỗ trợ hành động: ' + action };
    }
  } catch (err) {
    return { ok: false, message: err && err.message ? err.message : String(err) };
  }
}

/* ================= KHỞI TẠO CƠ SỞ DỮ LIỆU GOOGLE SHEETS ================= */

function ensureSheetsFast_() {
  const c = CacheService.getScriptCache();
  if (c.get('CLB_SHEETS_READY_V1')) return;
  ensureSheets_();
  c.put('CLB_SHEETS_READY_V1', '1', 600);
}

function invalidateSettingsCache_() {
  try { CacheService.getScriptCache().remove('CLB_SETTINGS_CACHE_V1'); } catch (e) {}
}

function invalidateUserCache_(email) {
  try {
    const em = safeStr_(email).toLowerCase();
    if (em) CacheService.getScriptCache().remove('CLB_USR_' + em);
  } catch (e) {}
}

function ensureColumnHeader_(sh, colIndex, headerName) {
  if (!sh) return;
  if (sh.getLastColumn() < colIndex || safeStr_(sh.getRange(1, colIndex).getValue()) !== headerName) {
    sh.getRange(1, colIndex).setValue(headerName);
  }
}

function ensureSheets_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const today = formatToday_();

  // 0. CauLacBo (Đa câu lạc bộ)
  let shClubs = ss.getSheetByName(SHEETS.CLUBS);
  if (!shClubs) {
    shClubs = ss.insertSheet(SHEETS.CLUBS);
    shClubs.appendRow([
      'MaCLB', 'TenCLB', 'TenVietTat', 'ChuNhiem', 'MoTa',
      'NganHangBin', 'NganHangTen', 'NganHangStk', 'NganHangChuTk', 'TrangThai', 'NgayTao'
    ]);
    shClubs.setFrozenRows(1);
    shClubs.getRange(2, 1, 2, 11).setValues([
      ['CLB_IT', 'CLB Tin Học & Công Nghệ', 'IT', 'Nguyễn Minh Anh', 'Câu lạc bộ học thuật công nghệ thông tin', '', '', '', '', 'HOAT_DONG', today],
      ['CLB_VN', 'CLB Văn Nghệ & Sự Kiện', 'VN', 'Lê Thảo Vy', 'Câu lạc bộ âm nhạc, biểu diễn và tổ chức sự kiện', '', '', '', '', 'HOAT_DONG', today]
    ]);
  }

  // 1. Users (Cột 7: MaCLB - 'ALL' hoặc danh sách mã CLB cách nhau dấu phẩy)
  let shUsers = ss.getSheetByName(SHEETS.USERS);
  if (!shUsers) {
    shUsers = ss.insertSheet(SHEETS.USERS);
    shUsers.appendRow(['Email', 'HoTen', 'VaiTro', 'MatKhau', 'TrangThai', 'NgayTao', 'MaCLB']);
    shUsers.setFrozenRows(1);
    const defaultAdminHash = hashPasswordSecure_('Admin@1234');
    shUsers.appendRow(['admin@clb.local', 'Quản trị viên Hệ thống', 'admin', defaultAdminHash, 'HOAT_DONG', today, 'ALL']);
  } else {
    ensureColumnHeader_(shUsers, 7, 'MaCLB');
    migratePlaintextUserPasswords_(ss);
  }

  // 2. NhomCLB (Cột 7: MaCLB)
  let shGroups = ss.getSheetByName(SHEETS.GROUPS);
  if (!shGroups) {
    shGroups = ss.insertSheet(SHEETS.GROUPS);
    shGroups.appendRow(['MaNhom', 'TenNhom', 'TruongNhom', 'MoTa', 'TrangThai', 'NgayTao', 'MaCLB']);
    shGroups.setFrozenRows(1);
    shGroups.getRange(2, 1, 6, 7).setValues([
      ['BCN', 'Ban Chủ nhiệm', '', 'Ban điều hành câu lạc bộ', 'HOAT_DONG', today, 'CLB_IT'],
      ['CHUYEN_MON', 'Ban Chuyên môn', '', 'Tổ chức sinh hoạt chuyên môn', 'HOAT_DONG', today, 'CLB_IT'],
      ['TRUYEN_THONG', 'Ban Truyền thông', '', 'Thiết kế, chụp ảnh, bài viết', 'HOAT_DONG', today, 'CLB_IT'],
      ['HAU_CAN', 'Ban Sự kiện & Hậu cần', '', 'Tổ chức sự kiện và liên hoan', 'HOAT_DONG', today, 'CLB_IT'],
      ['BCN', 'Ban Chủ nhiệm', '', 'Ban điều hành CLB Văn Nghệ', 'HOAT_DONG', today, 'CLB_VN'],
      ['BIEU_DIEN', 'Đội Biểu diễn', '', 'Đội hát, múa, nhạc cụ', 'HOAT_DONG', today, 'CLB_VN']
    ]);
  } else {
    ensureColumnHeader_(shGroups, 7, 'MaCLB');
  }

  // 3. ThanhVien (Cột 9: MaCLB)
  let shMembers = ss.getSheetByName(SHEETS.MEMBERS);
  if (!shMembers) {
    shMembers = ss.insertSheet(SHEETS.MEMBERS);
    shMembers.appendRow(['MaTV', 'HoTen', 'MaNhom', 'ChucVu', 'Email', 'SoDienThoai', 'TrangThai', 'GhiChu', 'MaCLB']);
    shMembers.setFrozenRows(1);
    shMembers.getRange(2, 1, 5, 9).setValues([
      ['TV001', 'Nguyễn Minh Anh', 'BCN', 'Chủ nhiệm', 'minhanh@clb.local', '0901000001', 'DANG_HOAT_DONG', '', 'CLB_IT'],
      ['TV002', 'Trần Quốc Bảo', 'CHUYEN_MON', 'Trưởng ban', 'quocbao@clb.local', '0901000002', 'DANG_HOAT_DONG', '', 'CLB_IT'],
      ['TV003', 'Phạm Gia Huy', 'HAU_CAN', 'Thành viên', 'giahuy@clb.local', '0901000004', 'DANG_HOAT_DONG', '', 'CLB_IT'],
      ['TV004', 'Lê Thảo Vy', 'BCN', 'Chủ nhiệm', 'thaovy@clb.local', '0901000003', 'DANG_HOAT_DONG', '', 'CLB_VN'],
      ['TV005', 'Hoàng Nhật Minh', 'BIEU_DIEN', 'Thành viên', 'nhatminh@clb.local', '0901000005', 'DANG_HOAT_DONG', '', 'CLB_VN']
    ]);
  } else {
    ensureColumnHeader_(shMembers, 9, 'MaCLB');
  }

  // 4. DotThu (Cột 11: MaCLB)
  let shCamp = ss.getSheetByName(SHEETS.CAMPAIGNS);
  if (!shCamp) {
    shCamp = ss.insertSheet(SHEETS.CAMPAIGNS);
    shCamp.appendRow([
      'MaDot', 'TenDot', 'LoaiQuy', 'SoTienMacDinh', 'NhomApDung',
      'HanDong', 'TrangThai', 'MoTa', 'NgayTao', 'NguoiTao', 'MaCLB'
    ]);
    shCamp.setFrozenRows(1);
  } else {
    ensureColumnHeader_(shCamp, 11, 'MaCLB');
  }

  // 5. PhieuThu (Cột 19: MaCLB)
  let shRec = ss.getSheetByName(SHEETS.RECEIPTS);
  if (!shRec) {
    shRec = ss.insertSheet(SHEETS.RECEIPTS);
    shRec.appendRow([
      'MaPhieu', 'NgayLap', 'MaDot', 'TenDot', 'LoaiQuy',
      'MaTV', 'HoTen', 'MaNhom', 'Email', 'SoTien',
      'PhuongThuc', 'TrangThai', 'NgayThanhToan', 'NguoiXacNhan',
      'MaThamChieuNH', 'LanGuiMail', 'GhiChu', 'NguoiLap', 'MaCLB'
    ]);
    shRec.setFrozenRows(1);
  } else {
    ensureColumnHeader_(shRec, 19, 'MaCLB');
  }

  // 6. LichSuThanhToan (Cột 14: MaCLB)
  let shPayHist = ss.getSheetByName(SHEETS.PAYMENT_HISTORY);
  if (!shPayHist) {
    shPayHist = ss.insertSheet(SHEETS.PAYMENT_HISTORY);
    shPayHist.appendRow([
      'MaLichSu', 'ThoiGianThanhToan', 'MaPhieu', 'MaDot', 'TenDot',
      'LoaiQuy', 'MaTV', 'HoTen', 'MaNhom', 'SoTien',
      'KenhGachNo', 'NguoiXacNhan', 'MaThamChieuNH', 'MaCLB'
    ]);
    shPayHist.setFrozenRows(1);
  } else {
    ensureColumnHeader_(shPayHist, 14, 'MaCLB');
  }

  // 7. CaiDat
  let shSettings = ss.getSheetByName(SHEETS.SETTINGS);
  if (!shSettings) {
    shSettings = ss.insertSheet(SHEETS.SETTINGS);
    shSettings.appendRow(['Khoa', 'GiaTri', 'MoTa']);
    shSettings.setFrozenRows(1);
    const defaults = [
      ['TEN_CLB', 'CÂU LẠC BỘ SINH VIÊN', 'Tên hiển thị câu lạc bộ'],
      ['GIA_QUY_CLB', '50000', 'Mức thu mặc định Quỹ Câu Lạc Bộ (VNĐ/đợt)'],
      ['GIA_LIEN_HOAN', '150000', 'Mức thu mặc định Tiền Liên Hoan (VNĐ/đợt)'],
      ['QUYEN_BAM_THANH_TOAN', 'admin,thu_quy', 'Các vai trò được phép bấm xác nhận thanh toán'],
      ['DS_USER_BAM_THANH_TOAN', '', 'Danh sách email được chỉ định thêm quyền xác nhận thanh toán'],
      ['LINK_THANH_TOAN', '', 'Đường link cổng thanh toán VietQR gửi trong email'],
      ['TIEU_DE_MAIL_THANH_TOAN', '[{{TEN_CLB}}] Thông báo đóng {{LOAI_QUY}} - {{TEN_DOT}}', 'Tiêu đề email thông báo đóng tiền'],
      ['NOI_DUNG_MAIL_THANH_TOAN', 'Chào {{HO_TEN}} ({{MA_TV}} - Nhóm {{TEN_NHOM}}),\n\nBan Thủ quỹ thông báo khoản cần đóng:\n- Loại quỹ: {{LOAI_QUY}}\n- Đợt thu: {{TEN_DOT}}\n- Mã phiếu: {{MA_PHIEU}}\n- Số tiền: {{SO_TIEN}} VNĐ\n- Hạn đóng: {{HAN_DONG}}\n\nVui lòng bấm vào link sau để xem mã VietQR thanh toán nhanh:\n{{LINK_THANH_TOAN}}\n\nTrân trọng cảm ơn!', 'Nội dung email thông báo đóng tiền'],
      ['BANKOPENAPI_ENABLED', 'KHONG', 'Bật/tắt đối soát tự động BankOpenAPI.com (CO/KHONG)'],
      ['BANKOPENAPI_BASE_URL', 'https://app.bankopenapi.com/api/v1', 'URL API của BankOpenAPI.com'],
      ['BANKOPENAPI_BANK_ACCOUNT_ID', '', 'ID tài khoản ngân hàng trên BankOpenAPI'],
      ['NGAN_HANG_BIN', '970403', 'Mã BIN NAPAS ngân hàng nhận tiền VietQR'],
      ['NGAN_HANG_TEN', 'Sacombank', 'Tên ngân hàng hiển thị'],
      ['NGAN_HANG_STK', '', 'Số tài khoản ngân hàng nhận quỹ'],
      ['NGAN_HANG_CHU_TK', 'QUY CAU LAC BO', 'Tên chủ tài khoản không dấu']
    ];
    shSettings.getRange(2, 1, defaults.length, 3).setValues(defaults);
  }

  // 8. _WebhookEvents
  let shWh = ss.getSheetByName(SHEETS.WEBHOOK_EVENTS);
  if (!shWh) {
    shWh = ss.insertSheet(SHEETS.WEBHOOK_EVENTS);
    shWh.appendRow(['EventKey', 'EventType', 'MaPhieu', 'ThoiGian', 'TomTat']);
    shWh.setFrozenRows(1);
    try { shWh.hideSheet(); } catch (e) {}
  }

  // 9. _SecurityAuditLog
  let shSec = ss.getSheetByName(SHEETS.SECURITY_LOGS);
  if (!shSec) {
    shSec = ss.insertSheet(SHEETS.SECURITY_LOGS);
    shSec.appendRow(['ThoiGian', 'SuKien', 'TaiKhoan', 'DiaChiIp', 'ChiTiet']);
    shSec.setFrozenRows(1);
    try { shSec.hideSheet(); } catch (e) {}
  }

  // 10. LogEmail
  let shMail = ss.getSheetByName(SHEETS.EMAIL_LOGS);
  if (!shMail) {
    shMail = ss.insertSheet(SHEETS.EMAIL_LOGS);
    shMail.appendRow(['ThoiGian', 'NguoiNhan', 'TieuDe', 'MaPhieu', 'TrangThai', 'NguoiGui']);
    shMail.setFrozenRows(1);
  }
}

/* ================= BẢO MẬT: PBKDF2-SHA256, PHIÊN KÝ SỐ, CHỐNG INJECTION ================= */

function bytesToHex_(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const v = (bytes[i] + 256) % 256;
    out += (v < 16 ? '0' : '') + v.toString(16);
  }
  return out;
}

function sha256Hex_(text) {
  return bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text || ''), Utilities.Charset.UTF_8));
}

function hmacSha256Hex_(message, secret) {
  return bytesToHex_(Utilities.computeHmacSha256Signature(String(message || ''), String(secret || ''), Utilities.Charset.UTF_8));
}

function timingSafeEqual_(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  if (s1.length !== s2.length) return false;
  let diff = 0;
  for (let i = 0; i < s1.length; i++) {
    diff |= s1.charCodeAt(i) ^ s2.charCodeAt(i);
  }
  return diff === 0;
}

function generateCryptoHex_(numChars) {
  let out = '';
  while (out.length < numChars) {
    out += sha256Hex_(Utilities.getUuid() + ':' + Date.now() + ':' + Math.random());
  }
  return out.slice(0, numChars);
}

function safeSheetCell_(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  const s = String(val);
  if (/^[=+\-@\t\r]/.test(s)) return "'" + s;
  return s;
}

function assertNoDangerousKeys_(obj, depth) {
  if (!obj || typeof obj !== 'object' || depth > 8) return;
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
      throw new Error('Dữ liệu đầu vào chứa khóa không hợp lệ.');
    }
    if (obj[k] && typeof obj[k] === 'object') {
      assertNoDangerousKeys_(obj[k], depth + 1);
    }
  }
}

function getSecret_() {
  const props = PropertiesService.getScriptProperties();
  let sec = props.getProperty('CLB_SESSION_SECRET_V1');
  if (!sec || sec.length < 32) {
    sec = generateCryptoHex_(64);
    props.setProperty('CLB_SESSION_SECRET_V1', sec);
  }
  return sec;
}

function hashPasswordSecure_(plainPassword, customSalt, customRounds) {
  const salt = customSalt || generateCryptoHex_(32);
  const rounds = customRounds || 2500;
  let dk = hmacSha256Hex_(salt + ':' + String(plainPassword || ''), 'CLB_PBKDF2_V1');
  for (let i = 1; i < rounds; i++) {
    dk = sha256Hex_(dk + ':' + salt);
  }
  return 'pbkdf2$sha256$' + rounds + '$' + salt + '$' + dk;
}

function isPasswordHashed_(storedVal) {
  return String(storedVal || '').indexOf('pbkdf2$sha256$') === 0;
}

function verifyPasswordSecure_(plainPassword, storedVal) {
  const s = String(storedVal || '');
  if (!s) return false;
  if (isPasswordHashed_(s)) {
    const parts = s.split('$');
    if (parts.length !== 5) return false;
    const rounds = parseInt(parts[2], 10) || 2500;
    const salt = parts[3];
    const computed = hashPasswordSecure_(plainPassword, salt, rounds);
    return timingSafeEqual_(computed, s);
  }
  return timingSafeEqual_(String(plainPassword || ''), s);
}

function validateStrongPasswordPolicy_(pw) {
  const s = String(pw || '');
  if (s.length < 6) return 'Mật khẩu phải có ít nhất 6 ký tự.';
  return '';
}

function migratePlaintextUserPasswords_(ss) {
  const sh = ss.getSheetByName(SHEETS.USERS);
  if (!sh || sh.getLastRow() < 2) return;
  const data = sh.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    const pw = safeStr_(data[i][3]);
    if (pw && !isPasswordHashed_(pw)) {
      sh.getRange(i + 1, 4).setValue(hashPasswordSecure_(pw));
    }
  }
}

function getPasswordFingerprint_(user) {
  return sha256Hex_(safeStr_(user.matKhau)).slice(0, 16);
}

function createSignedToken_(user) {
  const payloadObj = {
    e: safeStr_(user.email).toLowerCase(),
    r: safeStr_(user.vaiTro),
    fp: getPasswordFingerprint_(user),
    exp: Date.now() + 12 * 60 * 60 * 1000,
    jti: generateCryptoHex_(16)
  };
  const b64 = Utilities.base64EncodeWebSafe(JSON.stringify(payloadObj));
  const sig = hmacSha256Hex_(b64, getSecret_());
  return b64 + '.' + sig;
}

function authenticateToken_(token) {
  if (!token || token.indexOf('.') === -1) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const expectedSig = hmacSha256Hex_(parts[0], getSecret_());
  if (!timingSafeEqual_(parts[1], expectedSig)) return null;

  let payload;
  try {
    const jsonStr = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString();
    payload = JSON.parse(jsonStr);
  } catch (e) {
    return null;
  }
  if (!payload || !payload.e || Date.now() > Number(payload.exp || 0)) return null;

  const cache = CacheService.getScriptCache();
  if (payload.jti && cache.get('REVOKED_JTI_' + payload.jti)) return null;

  const user = findUserByEmail_(payload.e, false);
  if (!user || user.trangThai !== 'HOAT_DONG') return null;
  if (getPasswordFingerprint_(user) !== payload.fp) return null;
  return user;
}

function logoutSession_(token, authUser, ctx) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length === 2) {
      const p = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
      if (p && p.jti) CacheService.getScriptCache().put('REVOKED_JTI_' + p.jti, '1', 43200);
    }
  } catch (e) {}
  appendSecurityAuditLog_('LOGOUT', authUser.email, ctx.clientIp, 'Đăng xuất phiên làm việc');
  return { ok: true, message: 'Đã đăng xuất an toàn.' };
}

function rotateSessionSecret_(authUser, ctx) {
  const newSec = generateCryptoHex_(64);
  PropertiesService.getScriptProperties().setProperty('CLB_SESSION_SECRET_V1', newSec);
  const newToken = createSignedToken_(authUser);
  appendSecurityAuditLog_('ROTATE_SECRET', authUser.email, ctx.clientIp, 'Xoay khóa phiên toàn hệ thống');
  return { ok: true, newToken: newToken, message: 'Đã đăng xuất bắt buộc mọi thiết bị khác và cấp khóa phiên mới.' };
}

function unlockLoginLocksAction_(authUser, ctx) {
  PropertiesService.getScriptProperties().setProperty('CLB_LOCK_EPOCH', String(Date.now()));
  appendSecurityAuditLog_('UNLOCK_LOCKS', authUser.email, ctx.clientIp, 'Mở khóa tạm đăng nhập toàn hệ thống');
  return { ok: true, message: 'Đã mở khóa toàn bộ tài khoản bị tạm khóa đăng nhập.' };
}

function checkRateLimitBucket_(bucketKey, maxHits, windowSec) {
  const epoch = PropertiesService.getScriptProperties().getProperty('CLB_LOCK_EPOCH') || '0';
  const k = 'RL_' + epoch + '_' + sha256Hex_(bucketKey).slice(0, 24);
  const cache = CacheService.getScriptCache();
  const cur = parseInt(cache.get(k) || '0', 10);
  if (cur >= maxHits) return { allowed: false, hits: cur };
  cache.put(k, String(cur + 1), windowSec);
  return { allowed: true, hits: cur + 1 };
}

function clearRateLimitBucket_(bucketKey) {
  const epoch = PropertiesService.getScriptProperties().getProperty('CLB_LOCK_EPOCH') || '0';
  const k = 'RL_' + epoch + '_' + sha256Hex_(bucketKey).slice(0, 24);
  try { CacheService.getScriptCache().remove(k); } catch (e) {}
}

function appendSecurityAuditLog_(eventCode, actorEmail, clientIp, detail) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh = ss.getSheetByName(SHEETS.SECURITY_LOGS);
    if (!sh) return;
    sh.appendRow([
      formatNow_(),
      safeSheetCell_(eventCode),
      safeSheetCell_(actorEmail || ''),
      safeSheetCell_(clientIp || ''),
      safeSheetCell_(detail || '')
    ]);
    if (sh.getLastRow() > 600) {
      sh.deleteRows(2, sh.getLastRow() - 500);
    }
  } catch (e) {}
}

function getSecurityAuditLogsList_(ss, limit) {
  const sh = ss.getSheetByName(SHEETS.SECURITY_LOGS);
  if (!sh || sh.getLastRow() < 2) return [];
  const data = sh.getDataRange().getValues();
  const out = [];
  for (let i = data.length - 1; i >= 1 && out.length < (limit || 40); i--) {
    out.push({
      thoiGian: normalizeDateOrText_(data[i][0]),
      suKien: safeStr_(data[i][1]),
      taiKhoan: safeStr_(data[i][2]),
      diaChiIp: safeStr_(data[i][3]),
      chiTiet: safeStr_(data[i][4])
    });
  }
  return out;
}

function requireRoles_(user, allowedRoles) {
  if (!user || allowedRoles.indexOf(user.vaiTro) === -1) {
    throw new Error('Tài khoản của bạn không có quyền thực hiện thao tác này.');
  }
}

/* ================= ĐĂNG NHẬP & QUẢN LÝ TÀI KHOẢN ================= */

function findUserByEmail_(email, bypassCache) {
  const em = safeStr_(email).toLowerCase();
  if (!em) return null;
  const cache = CacheService.getScriptCache();
  const ck = 'CLB_USR_' + em;
  if (!bypassCache) {
    const cached = cache.get(ck);
    if (cached) {
      try { return JSON.parse(cached); } catch (e) {}
    }
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEETS.USERS);
  if (!sh || sh.getLastRow() < 2) return null;
  const data = sh.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (safeStr_(data[i][0]).toLowerCase() === em) {
      const obj = {
        rowIndex: i + 1,
        email: safeStr_(data[i][0]).toLowerCase(),
        hoTen: safeStr_(data[i][1]),
        vaiTro: safeStr_(data[i][2]) || 'cong_tac_vien',
        matKhau: safeStr_(data[i][3]),
        trangThai: safeStr_(data[i][4]) || 'HOAT_DONG',
        ngayTao: normalizeDateOrText_(data[i][5]),
        maCLB: normalizeUserClubScope_(data[i][6], safeStr_(data[i][2]) || 'cong_tac_vien')
      };
      try { cache.put(ck, JSON.stringify(obj), 300); } catch (e) {}
      return obj;
    }
  }
  return null;
}

function loginPassword_(payload, ctx) {
  const email = safeStr_(payload.email).toLowerCase();
  const password = String(payload.password || '');
  if (!email || !password) return { ok: false, message: 'Vui lòng nhập đầy đủ Email và Mật khẩu.' };

  const rl = checkRateLimitBucket_('LOGIN_' + email, 7, 900);
  if (!rl.allowed) {
    appendSecurityAuditLog_('LOGIN_LOCKED', email, ctx.clientIp, 'Vượt quá 7 lần nhập sai mật khẩu');
    return { ok: false, message: 'Tài khoản tạm khóa 15 phút do nhập sai mật khẩu nhiều lần.' };
  }

  const user = findUserByEmail_(email, true);
  if (!user || user.trangThai !== 'HOAT_DONG' || !verifyPasswordSecure_(password, user.matKhau)) {
    appendSecurityAuditLog_('LOGIN_FAIL', email, ctx.clientIp, 'Sai email hoặc mật khẩu');
    return { ok: false, message: 'Email hoặc mật khẩu không chính xác.' };
  }

  clearRateLimitBucket_('LOGIN_' + email);
  const token = createSignedToken_(user);
  appendSecurityAuditLog_('LOGIN_OK', user.email, ctx.clientIp, 'Đăng nhập bằng mật khẩu thành công');
  const initialData = getInitialData_(user);
  return { ok: true, token: token, user: initialData.user, initialData: initialData };
}

function requestOtp_(payload, ctx) {
  const email = safeStr_(payload.email).toLowerCase();
  if (!email) return { ok: false, message: 'Vui lòng nhập Email tài khoản.' };
  const rl = checkRateLimitBucket_('OTP_REQ_' + email, 5, 600);
  if (!rl.allowed) return { ok: false, message: 'Bạn vừa yêu cầu OTP nhiều lần, vui lòng chờ vài phút.' };

  const user = findUserByEmail_(email, true);
  if (!user || user.trangThai !== 'HOAT_DONG') {
    return { ok: false, message: 'Email chưa được cấp quyền hoặc đang bị khóa.' };
  }

  const otp = String(Math.floor(100000 + Math.random() * 900000));
  const cache = CacheService.getScriptCache();
  cache.put('CLB_OTP_' + email, JSON.stringify({ h: sha256Hex_(otp), tries: 0 }), 300);

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const settings = getSettingsMap_(ss);
  const clubName = settings.TEN_CLB || 'CÂU LẠC BỘ';
  MailApp.sendEmail({
    to: email,
    subject: '[' + clubName + '] Mã OTP đăng nhập hệ thống thu quỹ',
    body: 'Xin chào ' + user.hoTen + ',\n\nMã OTP đăng nhập của bạn là: ' + otp + ' (hiệu lực trong 5 phút).\nNếu bạn không yêu cầu mã này, vui lòng bỏ qua.'
  });
  appendSecurityAuditLog_('OTP_SENT', email, ctx.clientIp, 'Đã gửi mã OTP qua Gmail');
  return { ok: true, message: 'Đã gửi mã OTP 6 số tới email ' + email + '.' };
}

function verifyOtp_(payload, ctx) {
  const email = safeStr_(payload.email).toLowerCase();
  const otp = safeStr_(payload.otp);
  if (!email || !otp) return { ok: false, message: 'Nhập đủ Email và mã OTP.' };

  const cache = CacheService.getScriptCache();
  const raw = cache.get('CLB_OTP_' + email);
  if (!raw) return { ok: false, message: 'Mã OTP đã hết hạn hoặc chưa được gửi.' };
  const rec = JSON.parse(raw);

  if (!timingSafeEqual_(sha256Hex_(otp), rec.h)) {
    rec.tries = (rec.tries || 0) + 1;
    if (rec.tries >= 5) {
      cache.remove('CLB_OTP_' + email);
      return { ok: false, message: 'Nhập sai OTP quá 5 lần. Mã đã bị hủy, vui lòng gửi mã mới.' };
    }
    cache.put('CLB_OTP_' + email, JSON.stringify(rec), 300);
    return { ok: false, message: 'Mã OTP không chính xác.' };
  }

  cache.remove('CLB_OTP_' + email);
  const user = findUserByEmail_(email, true);
  if (!user || user.trangThai !== 'HOAT_DONG') return { ok: false, message: 'Tài khoản không còn hoạt động.' };
  const token = createSignedToken_(user);
  appendSecurityAuditLog_('OTP_LOGIN_OK', user.email, ctx.clientIp, 'Đăng nhập bằng OTP thành công');
  const initialData = getInitialData_(user);
  return { ok: true, token: token, user: initialData.user, initialData: initialData };
}

function changeMyPassword_(authUser, payload, ctx) {
  const curPw = String(payload.currentPassword || '');
  const newPw = String(payload.newPassword || '');
  const err = validateStrongPasswordPolicy_(newPw);
  if (err) return { ok: false, message: err };

  const freshUser = findUserByEmail_(authUser.email, true);
  if (!freshUser || !verifyPasswordSecure_(curPw, freshUser.matKhau)) {
    return { ok: false, message: 'Mật khẩu hiện tại không chính xác.' };
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEETS.USERS);
  const newHash = hashPasswordSecure_(newPw);
  sh.getRange(freshUser.rowIndex, 4).setValue(newHash);
  invalidateUserCache_(freshUser.email);
  freshUser.matKhau = newHash;
  const newToken = createSignedToken_(freshUser);
  appendSecurityAuditLog_('CHANGE_PASSWORD', freshUser.email, ctx.clientIp, 'Đổi mật khẩu thành công');
  return { ok: true, newToken: newToken, message: 'Đã cập nhật mật khẩu bảo mật thành công!' };
}

function saveUser_(authUser, payload) {
  const email = safeStr_(payload.email).toLowerCase();
  const hoTen = safeStr_(payload.hoTen);
  const vaiTro = safeStr_(payload.vaiTro) || 'cong_tac_vien';
  const matKhau = String(payload.matKhau || '');
  const trangThai = safeStr_(payload.trangThai) || 'HOAT_DONG';
  const maCLB = normalizeUserClubScope_(payload.maCLB, vaiTro);
  if (!email || !hoTen) return { ok: false, message: 'Vui lòng nhập đầy đủ Email và Họ tên.' };

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEETS.USERS);
  const data = sh.getDataRange().getValues();
  let foundRow = -1;
  for (let i = 1; i < data.length; i++) {
    if (safeStr_(data[i][0]).toLowerCase() === email) {
      foundRow = i + 1;
      break;
    }
  }

  if (foundRow === -1) {
    const pwErr = validateStrongPasswordPolicy_(matKhau);
    if (pwErr) return { ok: false, message: pwErr };
    sh.appendRow([
      safeSheetCell_(email),
      safeSheetCell_(hoTen),
      safeSheetCell_(vaiTro),
      hashPasswordSecure_(matKhau),
      safeSheetCell_(trangThai),
      formatToday_(),
      safeSheetCell_(maCLB)
    ]);
  } else {
    sh.getRange(foundRow, 2).setValue(safeSheetCell_(hoTen));
    sh.getRange(foundRow, 3).setValue(safeSheetCell_(vaiTro));
    sh.getRange(foundRow, 5).setValue(safeSheetCell_(trangThai));
    sh.getRange(foundRow, 7).setValue(safeSheetCell_(maCLB));
    if (matKhau) {
      const pwErr = validateStrongPasswordPolicy_(matKhau);
      if (pwErr) return { ok: false, message: pwErr };
      sh.getRange(foundRow, 4).setValue(hashPasswordSecure_(matKhau));
    }
  }

  invalidateUserCache_(email);
  return { ok: true, message: 'Đã lưu tài khoản ' + email + '.', users: getUsersList_(ss) };
}

function deleteUser_(authUser, payload) {
  const email = safeStr_(payload.email).toLowerCase();
  if (!email) return { ok: false, message: 'Thiếu email cần xóa.' };
  if (email === authUser.email) return { ok: false, message: 'Không thể tự xóa tài khoản đang đăng nhập.' };

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEETS.USERS);
  const data = sh.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (safeStr_(data[i][0]).toLowerCase() === email) {
      sh.deleteRow(i + 1);
      invalidateUserCache_(email);
      return { ok: true, message: 'Đã xóa tài khoản ' + email + '.', users: getUsersList_(ss) };
    }
  }
  return { ok: false, message: 'Không tìm thấy tài khoản ' + email + '.' };
}

/* ================= TẢI DỮ LIỆU KHỞI ĐỘNG (1-ROUND-TRIP TURBO) ================= */

function getInitialData_(authUser) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const settings = getSettingsMap_(ss);
  const canPay = canUserConfirmPayment_(authUser, settings);
  const isAdmin = authUser.vaiTro === 'admin';
  let webAppUrl = '';
  try { webAppUrl = ScriptApp.getService().getUrl() || ''; } catch (e) {}
  let mailQuota = 0;
  try { mailQuota = MailApp.getRemainingDailyQuota(); } catch (e) {}

  const clubs = getClubsList_(ss).filter(function(c) { return userCanAccessClub_(authUser, c.maCLB); });
  const groups = getGroupsList_(ss).filter(function(g) { return userCanAccessClub_(authUser, g.maCLB); });
  const members = getMembersList_(ss).filter(function(m) { return userCanAccessClub_(authUser, m.maCLB); });
  const campaigns = getCampaignsList_(ss).filter(function(c) { return userCanAccessClub_(authUser, c.maCLB); });
  const receipts = getReceiptsList_(ss).filter(function(r) { return userCanAccessClub_(authUser, r.maCLB); });
  const paymentHistory = getPaymentHistoryList_(ss).filter(function(h) { return userCanAccessClub_(authUser, h.maCLB); });

  return {
    ok: true,
    todayStr: formatToday_(),
    user: {
      email: authUser.email,
      hoTen: authUser.hoTen,
      vaiTro: authUser.vaiTro,
      maCLB: authUser.maCLB || 'ALL',
      canConfirmPayment: canPay
    },
    settings: settings,
    clubs: clubs,
    groups: groups,
    members: members,
    campaigns: campaigns,
    receipts: receipts,
    paymentHistory: paymentHistory,
    users: isAdmin ? getUsersList_(ss) : [],
    securityAuditLogs: isAdmin ? getSecurityAuditLogsList_(ss, 40) : [],
    bankOpenApiMeta: isAdmin ? getBankOpenApiConfigMeta_(settings) : {},
    webAppUrl: webAppUrl,
    webhookUrl: webAppUrl ? (webAppUrl + '?source=bankopenapi') : '',
    mailQuota: mailQuota
  };
}

/* ================= ĐỌC DỮ LIỆU CÁC BẢNG ================= */

function getSettingsMap_(ss, bypassCache) {
  const cache = CacheService.getScriptCache();
  if (!bypassCache) {
    const cached = cache.get('CLB_SETTINGS_CACHE_V1');
    if (cached) {
      try { return JSON.parse(cached); } catch (e) {}
    }
  }
  const sh = ss.getSheetByName(SHEETS.SETTINGS);
  const map = {};
  if (sh && sh.getLastRow() >= 2) {
    const data = sh.getDataRange().getValues();
    for (let i = 1; i < data.length; i++) {
      const k = safeStr_(data[i][0]);
      if (k) map[k] = safeStr_(data[i][1]);
    }
  }
  try { cache.put('CLB_SETTINGS_CACHE_V1', JSON.stringify(map), 300); } catch (e) {}
  return map;
}

function getDefaultClubCode_(ss) {
  const clubs = getClubsList_(ss);
  return clubs.length ? clubs[0].maCLB : DEFAULT_CLUB_CODE;
}

function getClubsList_(ss) {
  const sh = ss.getSheetByName(SHEETS.CLUBS);
  if (!sh || sh.getLastRow() < 2) return [];
  const data = sh.getDataRange().getValues();
  const out = [];
  for (let i = 1; i < data.length; i++) {
    const ma = normalizeClubCode_(data[i][0]);
    if (!ma) continue;
    out.push({
      maCLB: ma,
      tenCLB: safeStr_(data[i][1]) || ma,
      tenVietTat: safeStr_(data[i][2]) || ma,
      chuNhiem: safeStr_(data[i][3]),
      moTa: safeStr_(data[i][4]),
      nganHangBin: safeStr_(data[i][5]),
      nganHangTen: safeStr_(data[i][6]),
      nganHangStk: safeStr_(data[i][7]),
      nganHangChuTk: safeStr_(data[i][8]),
      trangThai: safeStr_(data[i][9]) || 'HOAT_DONG',
      ngayTao: normalizeDateOrText_(data[i][10])
    });
  }
  return out;
}

function getUsersList_(ss) {
  const sh = ss.getSheetByName(SHEETS.USERS);
  if (!sh || sh.getLastRow() < 2) return [];
  const data = sh.getDataRange().getValues();
  const out = [];
  for (let i = 1; i < data.length; i++) {
    const em = safeStr_(data[i][0]);
    if (!em) continue;
    const role = safeStr_(data[i][2]) || 'cong_tac_vien';
    out.push({
      email: em,
      hoTen: safeStr_(data[i][1]),
      vaiTro: role,
      trangThai: safeStr_(data[i][4]) || 'HOAT_DONG',
      ngayTao: normalizeDateOrText_(data[i][5]),
      maCLB: normalizeUserClubScope_(data[i][6], role)
    });
  }
  return out;
}

function getGroupsList_(ss) {
  const sh = ss.getSheetByName(SHEETS.GROUPS);
  if (!sh || sh.getLastRow() < 2) return [];
  const fallbackClub = getDefaultClubCode_(ss);
  const data = sh.getDataRange().getValues();
  const out = [];
  for (let i = 1; i < data.length; i++) {
    const ma = normalizeGroupCode_(data[i][0]);
    if (!ma) continue;
    out.push({
      maNhom: ma,
      tenNhom: safeStr_(data[i][1]) || ma,
      truongNhom: safeStr_(data[i][2]),
      moTa: safeStr_(data[i][3]),
      trangThai: safeStr_(data[i][4]) || 'HOAT_DONG',
      ngayTao: normalizeDateOrText_(data[i][5]),
      maCLB: normalizeClubCode_(data[i][6]) || fallbackClub
    });
  }
  return out;
}

function getMembersList_(ss) {
  const sh = ss.getSheetByName(SHEETS.MEMBERS);
  if (!sh || sh.getLastRow() < 2) return [];
  const fallbackClub = getDefaultClubCode_(ss);
  const data = sh.getDataRange().getValues();
  const out = [];
  for (let i = 1; i < data.length; i++) {
    const ma = safeStr_(data[i][0]);
    if (!ma) continue;
    out.push({
      maTV: ma,
      hoTen: safeStr_(data[i][1]),
      maNhom: normalizeGroupCode_(data[i][2]),
      chucVu: safeStr_(data[i][3]),
      email: safeStr_(data[i][4]).toLowerCase(),
      soDienThoai: safeStr_(data[i][5]),
      trangThai: safeStr_(data[i][6]) || 'DANG_HOAT_DONG',
      ghiChu: safeStr_(data[i][7]),
      maCLB: normalizeClubCode_(data[i][8]) || fallbackClub
    });
  }
  return out;
}

function getCampaignsList_(ss) {
  const sh = ss.getSheetByName(SHEETS.CAMPAIGNS);
  if (!sh || sh.getLastRow() < 2) return [];
  const fallbackClub = getDefaultClubCode_(ss);
  const data = sh.getDataRange().getValues();
  const out = [];
  for (let i = data.length - 1; i >= 1; i--) {
    const ma = safeStr_(data[i][0]);
    if (!ma) continue;
    const rawGroups = safeStr_(data[i][4]);
    const nhomList = rawGroups
      ? rawGroups.split(',').map(function(x) { return normalizeGroupCode_(x); }).filter(Boolean)
      : [];
    out.push({
      maDot: ma,
      tenDot: safeStr_(data[i][1]),
      loaiQuy: normalizeFundType_(data[i][2]),
      soTienMacDinh: Number(data[i][3]) || 0,
      nhomApDung: nhomList,
      hanDong: normalizeDateOrText_(data[i][5]),
      trangThai: safeStr_(data[i][6]) || 'DANG_MO',
      moTa: safeStr_(data[i][7]),
      ngayTao: normalizeDateOrText_(data[i][8]),
      nguoiTao: safeStr_(data[i][9]),
      maCLB: normalizeClubCode_(data[i][10]) || fallbackClub
    });
  }
  return out;
}

function getReceiptsList_(ss) {
  const sh = ss.getSheetByName(SHEETS.RECEIPTS);
  if (!sh || sh.getLastRow() < 2) return [];
  const fallbackClub = getDefaultClubCode_(ss);
  const data = sh.getDataRange().getValues();
  const out = [];
  for (let i = data.length - 1; i >= 1; i--) {
    const ma = safeStr_(data[i][0]);
    if (!ma) continue;
    out.push({
      maPhieu: ma,
      ngayLap: normalizeDateOrText_(data[i][1]),
      maDot: safeStr_(data[i][2]),
      tenDot: safeStr_(data[i][3]),
      loaiQuy: normalizeFundType_(data[i][4]),
      maTV: safeStr_(data[i][5]),
      hoTen: safeStr_(data[i][6]),
      maNhom: normalizeGroupCode_(data[i][7]),
      email: safeStr_(data[i][8]).toLowerCase(),
      soTien: Number(data[i][9]) || 0,
      phuongThuc: safeStr_(data[i][10]) || 'CHUYEN_KHOAN',
      trangThai: safeStr_(data[i][11]) || 'CHO_THANH_TOAN',
      ngayThanhToan: normalizeDateOrText_(data[i][12]),
      nguoiXacNhan: safeStr_(data[i][13]),
      maThamChieuNH: safeStr_(data[i][14]),
      lanGuiMail: normalizeDateOrText_(data[i][15]),
      ghiChu: safeStr_(data[i][16]),
      nguoiLap: safeStr_(data[i][17]),
      maCLB: normalizeClubCode_(data[i][18]) || fallbackClub
    });
  }
  return out;
}

function getPaymentHistoryList_(ss) {
  const sh = ss.getSheetByName(SHEETS.PAYMENT_HISTORY);
  if (!sh || sh.getLastRow() < 2) return [];
  const fallbackClub = getDefaultClubCode_(ss);
  const data = sh.getDataRange().getValues();
  const out = [];
  for (let i = data.length - 1; i >= 1; i--) {
    const ma = safeStr_(data[i][0]);
    if (!ma) continue;
    out.push({
      maLichSu: ma,
      thoiGianThanhToan: normalizeDateOrText_(data[i][1]),
      maPhieu: safeStr_(data[i][2]),
      maDot: safeStr_(data[i][3]),
      tenDot: safeStr_(data[i][4]),
      loaiQuy: normalizeFundType_(data[i][5]),
      maTV: safeStr_(data[i][6]),
      hoTen: safeStr_(data[i][7]),
      maNhom: normalizeGroupCode_(data[i][8]),
      soTien: Number(data[i][9]) || 0,
      kenhGachNo: safeStr_(data[i][10]) || 'THU_CONG',
      nguoiXacNhan: safeStr_(data[i][11]),
      maThamChieuNH: safeStr_(data[i][12]),
      maCLB: normalizeClubCode_(data[i][13]) || fallbackClub
    });
  }
  return out;
}

/* ================= CRUD CÂU LẠC BỘ (ĐA CLB) ================= */

function saveClub_(authUser, p) {
  const tenCLB = safeStr_(p.tenCLB);
  let maCLB = normalizeClubCode_(p.maCLB);
  if (!tenCLB) return { ok: false, message: 'Vui lòng nhập Tên Câu lạc bộ.' };
  if (!maCLB) {
    const slug = stripVnAccents_(tenCLB).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 14);
    maCLB = 'CLB_' + (slug || String(Date.now()).slice(-4));
  }
  const tenVietTat = safeStr_(p.tenVietTat) || maCLB.replace(/^CLB_/, '').slice(0, 8);
  const chuNhiem = safeStr_(p.chuNhiem);
  const moTa = safeStr_(p.moTa);
  const nganHangBin = safeStr_(p.nganHangBin);
  const nganHangTen = safeStr_(p.nganHangTen);
  const nganHangStk = safeStr_(p.nganHangStk);
  const nganHangChuTk = safeStr_(p.nganHangChuTk);
  const trangThai = safeStr_(p.trangThai) || 'HOAT_DONG';

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEETS.CLUBS);
  const data = sh.getDataRange().getValues();
  let rowIdx = -1;
  for (let i = 1; i < data.length; i++) {
    if (normalizeClubCode_(data[i][0]) === maCLB) {
      rowIdx = i + 1;
      break;
    }
  }

  const today = formatToday_();
  let isNew = false;
  if (rowIdx === -1) {
    isNew = true;
    sh.appendRow([
      safeSheetCell_(maCLB),
      safeSheetCell_(tenCLB),
      safeSheetCell_(tenVietTat),
      safeSheetCell_(chuNhiem),
      safeSheetCell_(moTa),
      safeSheetCell_(nganHangBin),
      safeSheetCell_(nganHangTen),
      safeSheetCell_(nganHangStk),
      safeSheetCell_(nganHangChuTk),
      safeSheetCell_(trangThai),
      today
    ]);
    if (p.seedDefaultGroup !== false) {
      const shGroups = ss.getSheetByName(SHEETS.GROUPS);
      shGroups.appendRow(['BCN', 'Ban Chủ nhiệm', safeSheetCell_(chuNhiem), 'Ban điều hành ' + tenCLB, 'HOAT_DONG', today, safeSheetCell_(maCLB)]);
    }
  } else {
    sh.getRange(rowIdx, 2, 1, 9).setValues([[
      safeSheetCell_(tenCLB),
      safeSheetCell_(tenVietTat),
      safeSheetCell_(chuNhiem),
      safeSheetCell_(moTa),
      safeSheetCell_(nganHangBin),
      safeSheetCell_(nganHangTen),
      safeSheetCell_(nganHangStk),
      safeSheetCell_(nganHangChuTk),
      safeSheetCell_(trangThai)
    ]]);
  }

  return {
    ok: true,
    maCLB: maCLB,
    message: isNew ? ('Đã tạo câu lạc bộ mới: ' + tenCLB + ' (' + maCLB + ').') : ('Đã cập nhật câu lạc bộ ' + tenCLB + '.'),
    clubs: getClubsList_(ss).filter(function(c) { return userCanAccessClub_(authUser, c.maCLB); }),
    groups: getGroupsList_(ss).filter(function(g) { return userCanAccessClub_(authUser, g.maCLB); })
  };
}

function deleteClub_(authUser, p) {
  const maCLB = normalizeClubCode_(p.maCLB);
  if (!maCLB) return { ok: false, message: 'Thiếu mã câu lạc bộ cần xóa.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const hasReceipts = getReceiptsList_(ss).some(function(r) { return r.maCLB === maCLB; });
  if (hasReceipts) {
    return { ok: false, message: 'CLB ' + maCLB + ' đã phát sinh phiếu thu nên không thể xóa. Hãy chuyển trạng thái sang "Ngừng hoạt động".' };
  }
  const hasMembers = getMembersList_(ss).some(function(m) { return m.maCLB === maCLB; });
  if (hasMembers) {
    return { ok: false, message: 'CLB ' + maCLB + ' vẫn còn thành viên. Hãy xóa hoặc chuyển thành viên trước khi xóa CLB.' };
  }
  const sh = ss.getSheetByName(SHEETS.CLUBS);
  const data = sh.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (normalizeClubCode_(data[i][0]) === maCLB) {
      sh.deleteRow(i + 1);
      return {
        ok: true,
        message: 'Đã xóa câu lạc bộ ' + maCLB + '.',
        clubs: getClubsList_(ss).filter(function(c) { return userCanAccessClub_(authUser, c.maCLB); })
      };
    }
  }
  return { ok: false, message: 'Không tìm thấy câu lạc bộ ' + maCLB + '.' };
}

/* ================= CRUD NHÓM CLB ================= */

function saveGroup_(authUser, p) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const maCLB = normalizeClubCode_(p.maCLB) || getDefaultClubCode_(ss);
  const maNhom = normalizeGroupCode_(p.maNhom);
  const tenNhom = safeStr_(p.tenNhom);
  const truongNhom = safeStr_(p.truongNhom);
  const moTa = safeStr_(p.moTa);
  const trangThai = safeStr_(p.trangThai) || 'HOAT_DONG';
  if (!maCLB || !maNhom || !tenNhom) return { ok: false, message: 'Vui lòng chọn CLB và nhập Mã nhóm, Tên nhóm.' };
  if (!userCanAccessClub_(authUser, maCLB)) return { ok: false, message: 'Bạn không có quyền quản lý CLB ' + maCLB + '.' };

  const sh = ss.getSheetByName(SHEETS.GROUPS);
  const fallbackClub = getDefaultClubCode_(ss);
  const data = sh.getDataRange().getValues();
  let rowIdx = -1;
  for (let i = 1; i < data.length; i++) {
    const rowClub = normalizeClubCode_(data[i][6]) || fallbackClub;
    if (rowClub === maCLB && normalizeGroupCode_(data[i][0]) === maNhom) {
      rowIdx = i + 1;
      break;
    }
  }

  if (rowIdx === -1) {
    sh.appendRow([
      safeSheetCell_(maNhom),
      safeSheetCell_(tenNhom),
      safeSheetCell_(truongNhom),
      safeSheetCell_(moTa),
      safeSheetCell_(trangThai),
      formatToday_(),
      safeSheetCell_(maCLB)
    ]);
  } else {
    sh.getRange(rowIdx, 2, 1, 4).setValues([[
      safeSheetCell_(tenNhom),
      safeSheetCell_(truongNhom),
      safeSheetCell_(moTa),
      safeSheetCell_(trangThai)
    ]]);
    sh.getRange(rowIdx, 7).setValue(safeSheetCell_(maCLB));
  }

  return {
    ok: true,
    message: 'Đã lưu nhóm ' + tenNhom + ' (' + maNhom + ' - ' + maCLB + ').',
    groups: getGroupsList_(ss).filter(function(g) { return userCanAccessClub_(authUser, g.maCLB); })
  };
}

function deleteGroup_(authUser, p) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const maCLB = normalizeClubCode_(p.maCLB) || getDefaultClubCode_(ss);
  const maNhom = normalizeGroupCode_(p.maNhom);
  if (!maNhom) return { ok: false, message: 'Thiếu mã nhóm cần xóa.' };
  if (!userCanAccessClub_(authUser, maCLB)) return { ok: false, message: 'Bạn không có quyền xóa nhóm thuộc CLB ' + maCLB + '.' };

  const sh = ss.getSheetByName(SHEETS.GROUPS);
  const fallbackClub = getDefaultClubCode_(ss);
  const data = sh.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    const rowClub = normalizeClubCode_(data[i][6]) || fallbackClub;
    if (rowClub === maCLB && normalizeGroupCode_(data[i][0]) === maNhom) {
      sh.deleteRow(i + 1);
      return {
        ok: true,
        message: 'Đã xóa nhóm ' + maNhom + ' (' + maCLB + ').',
        groups: getGroupsList_(ss).filter(function(g) { return userCanAccessClub_(authUser, g.maCLB); })
      };
    }
  }
  return { ok: false, message: 'Không tìm thấy nhóm ' + maNhom + '.' };
}

/* ================= CRUD THÀNH VIÊN CLB ================= */

function saveMember_(authUser, p) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const maCLB = normalizeClubCode_(p.maCLB) || getDefaultClubCode_(ss);
  const maTV = safeStr_(p.maTV).toUpperCase();
  const hoTen = safeStr_(p.hoTen);
  const maNhom = normalizeGroupCode_(p.maNhom);
  const chucVu = safeStr_(p.chucVu) || 'Thành viên';
  const email = safeStr_(p.email).toLowerCase();
  const soDienThoai = safeStr_(p.soDienThoai);
  const trangThai = safeStr_(p.trangThai) || 'DANG_HOAT_DONG';
  const ghiChu = safeStr_(p.ghiChu);
  if (!maCLB || !maTV || !hoTen || !maNhom) {
    return { ok: false, message: 'Vui lòng chọn CLB và nhập đầy đủ Mã TV, Họ tên, Nhóm.' };
  }
  if (!userCanAccessClub_(authUser, maCLB)) return { ok: false, message: 'Bạn không có quyền thêm/sửa thành viên CLB ' + maCLB + '.' };

  const sh = ss.getSheetByName(SHEETS.MEMBERS);
  const fallbackClub = getDefaultClubCode_(ss);
  const data = sh.getDataRange().getValues();
  let rowIdx = -1;
  for (let i = 1; i < data.length; i++) {
    const rowClub = normalizeClubCode_(data[i][8]) || fallbackClub;
    if (rowClub === maCLB && safeStr_(data[i][0]).toUpperCase() === maTV) {
      rowIdx = i + 1;
      break;
    }
  }

  const rowVals = [
    safeSheetCell_(maTV),
    safeSheetCell_(hoTen),
    safeSheetCell_(maNhom),
    safeSheetCell_(chucVu),
    safeSheetCell_(email),
    safeSheetCell_(soDienThoai),
    safeSheetCell_(trangThai),
    safeSheetCell_(ghiChu),
    safeSheetCell_(maCLB)
  ];

  if (rowIdx === -1) {
    sh.appendRow(rowVals);
  } else {
    sh.getRange(rowIdx, 1, 1, 9).setValues([rowVals]);
  }

  return {
    ok: true,
    message: 'Đã lưu thành viên ' + hoTen + ' (' + maTV + ' - ' + maCLB + ').',
    members: getMembersList_(ss).filter(function(m) { return userCanAccessClub_(authUser, m.maCLB); })
  };
}

function importMembersBatch_(authUser, payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const defaultMaCLB = normalizeClubCode_(payload.maCLB) || getDefaultClubCode_(ss);
  if (!userCanAccessClub_(authUser, defaultMaCLB)) return { ok: false, message: 'Bạn không có quyền nhập thành viên cho CLB ' + defaultMaCLB + '.' };
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (!items.length) return { ok: false, message: 'Danh sách nhập trống.' };

  const sh = ss.getSheetByName(SHEETS.MEMBERS);
  const fallbackClub = getDefaultClubCode_(ss);
  const existing = sh.getDataRange().getValues();
  const mapRow = {};
  for (let i = 1; i < existing.length; i++) {
    const cCode = normalizeClubCode_(existing[i][8]) || fallbackClub;
    const mCode = safeStr_(existing[i][0]).toUpperCase();
    if (mCode) mapRow[cCode + '::' + mCode] = i + 1;
  }

  const toAppend = [];
  let updated = 0;
  for (let j = 0; j < items.length; j++) {
    const it = items[j] || {};
    const maCLB = normalizeClubCode_(it.maCLB) || defaultMaCLB;
    if (!userCanAccessClub_(authUser, maCLB)) continue;
    const maTV = safeStr_(it.maTV).toUpperCase();
    const hoTen = safeStr_(it.hoTen);
    const maNhom = normalizeGroupCode_(it.maNhom);
    if (!maTV || !hoTen || !maNhom) continue;
    const rowVals = [
      safeSheetCell_(maTV),
      safeSheetCell_(hoTen),
      safeSheetCell_(maNhom),
      safeSheetCell_(safeStr_(it.chucVu) || 'Thành viên'),
      safeSheetCell_(safeStr_(it.email).toLowerCase()),
      safeSheetCell_(safeStr_(it.soDienThoai)),
      'DANG_HOAT_DONG',
      safeSheetCell_(safeStr_(it.ghiChu)),
      safeSheetCell_(maCLB)
    ];
    const key = maCLB + '::' + maTV;
    if (mapRow[key]) {
      sh.getRange(mapRow[key], 1, 1, 9).setValues([rowVals]);
      updated++;
    } else {
      toAppend.push(rowVals);
      mapRow[key] = -1;
    }
  }

  if (toAppend.length) {
    sh.getRange(sh.getLastRow() + 1, 1, toAppend.length, 9).setValues(toAppend);
  }

  return {
    ok: true,
    message: 'Đã nhập ' + toAppend.length + ' thành viên mới và cập nhật ' + updated + ' thành viên.',
    members: getMembersList_(ss).filter(function(m) { return userCanAccessClub_(authUser, m.maCLB); })
  };
}

function deleteMember_(authUser, p) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const maCLB = normalizeClubCode_(p.maCLB);
  const maTV = safeStr_(p.maTV).toUpperCase();
  if (!maTV) return { ok: false, message: 'Thiếu Mã thành viên.' };
  const sh = ss.getSheetByName(SHEETS.MEMBERS);
  const fallbackClub = getDefaultClubCode_(ss);
  const data = sh.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    const rowClub = normalizeClubCode_(data[i][8]) || fallbackClub;
    if (safeStr_(data[i][0]).toUpperCase() === maTV && (!maCLB || rowClub === maCLB)) {
      if (!userCanAccessClub_(authUser, rowClub)) return { ok: false, message: 'Bạn không có quyền xóa thành viên CLB ' + rowClub + '.' };
      sh.deleteRow(i + 1);
      return {
        ok: true,
        message: 'Đã xóa thành viên ' + maTV + '.',
        members: getMembersList_(ss).filter(function(m) { return userCanAccessClub_(authUser, m.maCLB); })
      };
    }
  }
  return { ok: false, message: 'Không tìm thấy thành viên ' + maTV + '.' };
}

/* ================= TẠO ĐỢT THU MỚI & TÍCH CHỌN TỪNG NHÓM CẦN THU ================= */

function createCampaign_(authUser, p) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const maCLB = normalizeClubCode_(p.maCLB) || getDefaultClubCode_(ss);
    if (!userCanAccessClub_(authUser, maCLB)) return { ok: false, message: 'Bạn không có quyền tạo đợt thu cho CLB ' + maCLB + '.' };
    const tenDot = safeStr_(p.tenDot);
    const loaiQuy = normalizeFundType_(p.loaiQuy);
    const soTienMacDinh = Math.max(0, Math.round(Number(p.soTienMacDinh) || 0));
    const nhomApDung = Array.isArray(p.nhomApDung)
      ? p.nhomApDung.map(function(g) { return normalizeGroupCode_(g); }).filter(Boolean)
      : [];
    const hanDong = safeStr_(p.hanDong);
    const moTa = safeStr_(p.moTa);
    const autoGenerateReceipts = p.autoGenerateReceipts !== false;

    if (!tenDot) return { ok: false, message: 'Vui lòng nhập Tên đợt thu.' };
    if (soTienMacDinh <= 0) return { ok: false, message: 'Số tiền thu phải lớn hơn 0 VNĐ.' };
    if (!nhomApDung.length) return { ok: false, message: 'Vui lòng tích chọn ít nhất 1 nhóm cần thu.' };

    const shCamp = ss.getSheetByName(SHEETS.CAMPAIGNS);
    const prefix = loaiQuy === 'LIEN_HOAN' ? 'LH' : 'QCLB';
    const maDot = prefix + '-' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyMMdd') + '-' + String(Math.floor(100 + Math.random() * 900));

    shCamp.appendRow([
      safeSheetCell_(maDot),
      safeSheetCell_(tenDot),
      safeSheetCell_(loaiQuy),
      soTienMacDinh,
      safeSheetCell_(nhomApDung.join(',')),
      safeSheetCell_(hanDong),
      'DANG_MO',
      safeSheetCell_(moTa),
      formatToday_(),
      safeSheetCell_(authUser.hoTen + ' (' + authUser.email + ')'),
      safeSheetCell_(maCLB)
    ]);

    let createdCount = 0;
    let sentEmailCount = 0;
    let skippedEmailCount = 0;
    let mailQuota;
    const autoSendEmail = Boolean(p.autoSendEmail);
    if (autoGenerateReceipts) {
      const genRes = generateReceiptsForCampaignInternal_(ss, authUser, {
        maCLB: maCLB,
        maDot: maDot,
        tenDot: tenDot,
        loaiQuy: loaiQuy,
        soTien: soTienMacDinh,
        nhomList: nhomApDung,
        ghiChu: moTa,
        customMemberAmounts: p.customMemberAmounts || {}
      });
      createdCount = genRes.createdCount;
      if (autoSendEmail && genRes.createdMaPhieus && genRes.createdMaPhieus.length) {
        const mailRes = sendPaymentEmailsForIdsInternal_(ss, authUser, genRes.createdMaPhieus);
        sentEmailCount = mailRes.sentCount;
        skippedEmailCount = mailRes.skippedCount;
        mailQuota = mailRes.mailQuota;
      }
    }

    let msg = autoGenerateReceipts
      ? ('Đã tạo đợt thu "' + tenDot + '" (' + maDot + ') và sinh ' + createdCount + ' phiếu thu cho ' + nhomApDung.length + ' nhóm.')
      : ('Đã tạo đợt thu "' + tenDot + '" (' + maDot + ') cho ' + nhomApDung.length + ' nhóm.');
    if (autoGenerateReceipts && autoSendEmail && createdCount > 0) {
      msg += ' Đã tự động gửi ' + sentEmailCount + ' email thông báo' + (skippedEmailCount ? (' (bỏ qua ' + skippedEmailCount + ' TV chưa có email).') : '.');
    }

    const resObj = {
      ok: true,
      maDot: maDot,
      createdReceiptsCount: createdCount,
      sentEmailCount: sentEmailCount,
      message: msg,
      campaigns: getCampaignsList_(ss).filter(function(c) { return userCanAccessClub_(authUser, c.maCLB); }),
      receipts: getReceiptsList_(ss).filter(function(r) { return userCanAccessClub_(authUser, r.maCLB); })
    };
    if (mailQuota !== undefined) resObj.mailQuota = mailQuota;
    return resObj;
  } finally {
    lock.releaseLock();
  }
}

function updateCampaign_(authUser, p) {
  const maDot = safeStr_(p.maDot);
  if (!maDot) return { ok: false, message: 'Thiếu mã đợt thu.' };

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEETS.CAMPAIGNS);
  const data = sh.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (safeStr_(data[i][0]) === maDot) {
      if (p.tenDot !== undefined) sh.getRange(i + 1, 2).setValue(safeSheetCell_(safeStr_(p.tenDot)));
      if (p.soTienMacDinh !== undefined) sh.getRange(i + 1, 4).setValue(Math.max(0, Math.round(Number(p.soTienMacDinh) || 0)));
      if (Array.isArray(p.nhomApDung)) {
        const cleanGroups = p.nhomApDung.map(function(g) { return normalizeGroupCode_(g); }).filter(Boolean);
        sh.getRange(i + 1, 5).setValue(safeSheetCell_(cleanGroups.join(',')));
      }
      if (p.hanDong !== undefined) sh.getRange(i + 1, 6).setValue(safeSheetCell_(safeStr_(p.hanDong)));
      if (p.trangThai !== undefined) sh.getRange(i + 1, 7).setValue(safeSheetCell_(safeStr_(p.trangThai)));
      if (p.moTa !== undefined) sh.getRange(i + 1, 8).setValue(safeSheetCell_(safeStr_(p.moTa)));
      return { ok: true, message: 'Đã cập nhật đợt thu ' + maDot + '.', campaigns: getCampaignsList_(ss) };
    }
  }
  return { ok: false, message: 'Không tìm thấy đợt thu ' + maDot + '.' };
}

function deleteCampaign_(authUser, p) {
  const maDot = safeStr_(p.maDot);
  if (!maDot) return { ok: false, message: 'Thiếu mã đợt thu.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const shRec = ss.getSheetByName(SHEETS.RECEIPTS);
  if (shRec && shRec.getLastRow() >= 2) {
    const recData = shRec.getDataRange().getValues();
    for (let i = 1; i < recData.length; i++) {
      if (safeStr_(recData[i][2]) === maDot) {
        return { ok: false, message: 'Đợt thu ' + maDot + ' đã có phiếu thu phát sinh. Hãy chuyển trạng thái "Đã đóng" thay vì xóa.' };
      }
    }
  }
  const sh = ss.getSheetByName(SHEETS.CAMPAIGNS);
  const data = sh.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (safeStr_(data[i][0]) === maDot) {
      sh.deleteRow(i + 1);
      return { ok: true, message: 'Đã xóa đợt thu ' + maDot + '.', campaigns: getCampaignsList_(ss) };
    }
  }
  return { ok: false, message: 'Không tìm thấy đợt thu ' + maDot + '.' };
}

function generateCampaignReceipts_(authUser, p) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const maDot = safeStr_(p.maDot);
    const nhomList = Array.isArray(p.nhomApDung)
      ? p.nhomApDung.map(function(g) { return normalizeGroupCode_(g); }).filter(Boolean)
      : [];
    if (!maDot) return { ok: false, message: 'Thiếu mã đợt thu.' };

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const campaigns = getCampaignsList_(ss);
    const camp = campaigns.find(function(c) { return c.maDot === maDot; });
    if (!camp) return { ok: false, message: 'Không tìm thấy đợt thu ' + maDot + '.' };

    const targetGroups = nhomList.length ? nhomList : camp.nhomApDung;
    if (!targetGroups.length) return { ok: false, message: 'Vui lòng tích chọn ít nhất 1 nhóm cần sinh phiếu.' };

    // Cập nhật danh sách nhóm áp dụng của đợt thu nếu người dùng tích thêm nhóm mới
    const mergedGroups = Array.from(new Set((camp.nhomApDung || []).concat(targetGroups)));
    const shCamp = ss.getSheetByName(SHEETS.CAMPAIGNS);
    const cData = shCamp.getDataRange().getValues();
    for (let i = 1; i < cData.length; i++) {
      if (safeStr_(cData[i][0]) === maDot) {
        shCamp.getRange(i + 1, 5).setValue(safeSheetCell_(mergedGroups.join(',')));
        break;
      }
    }

    const customAmount = p.soTien ? Math.max(0, Math.round(Number(p.soTien) || 0)) : camp.soTienMacDinh;
    if (!userCanAccessClub_(authUser, camp.maCLB)) {
      return { ok: false, message: 'Bạn không có quyền sinh phiếu cho CLB ' + camp.maCLB + '.' };
    }
    const genRes = generateReceiptsForCampaignInternal_(ss, authUser, {
      maCLB: camp.maCLB,
      maDot: camp.maDot,
      tenDot: camp.tenDot,
      loaiQuy: camp.loaiQuy,
      soTien: customAmount || camp.soTienMacDinh,
      nhomList: targetGroups,
      ghiChu: safeStr_(p.ghiChu) || camp.moTa,
      customMemberAmounts: p.customMemberAmounts || {}
    });

    let sentEmailCount = 0;
    let skippedEmailCount = 0;
    let mailQuota;
    if (Boolean(p.autoSendEmail) && genRes.createdMaPhieus && genRes.createdMaPhieus.length) {
      const mailRes = sendPaymentEmailsForIdsInternal_(ss, authUser, genRes.createdMaPhieus);
      sentEmailCount = mailRes.sentCount;
      skippedEmailCount = mailRes.skippedCount;
      mailQuota = mailRes.mailQuota;
    }

    let msg = genRes.createdCount > 0
      ? ('Đã sinh bổ sung ' + genRes.createdCount + ' phiếu thu cho đợt "' + camp.tenDot + '" (bỏ qua ' + genRes.skippedCount + ' thành viên đã có phiếu).')
      : ('Tất cả thành viên thuộc các nhóm đã chọn đều đã có phiếu thu trong đợt "' + camp.tenDot + '".');
    if (Boolean(p.autoSendEmail) && genRes.createdCount > 0) {
      msg += ' Đã gửi ' + sentEmailCount + ' email thông báo' + (skippedEmailCount ? (' (bỏ qua ' + skippedEmailCount + ' TV chưa có email).') : '.');
    }

    const resObj = {
      ok: true,
      createdReceiptsCount: genRes.createdCount,
      skippedCount: genRes.skippedCount,
      sentEmailCount: sentEmailCount,
      message: msg,
      campaigns: getCampaignsList_(ss).filter(function(c) { return userCanAccessClub_(authUser, c.maCLB); }),
      receipts: getReceiptsList_(ss).filter(function(r) { return userCanAccessClub_(authUser, r.maCLB); })
    };
    if (mailQuota !== undefined) resObj.mailQuota = mailQuota;
    return resObj;
  } finally {
    lock.releaseLock();
  }
}

function generateReceiptsForCampaignInternal_(ss, authUser, opts) {
  const members = getMembersList_(ss);
  const shRec = ss.getSheetByName(SHEETS.RECEIPTS);
  const existingData = shRec.getLastRow() >= 2 ? shRec.getDataRange().getValues() : [];

  const existingMemberInCampaign = {};
  for (let i = 1; i < existingData.length; i++) {
    if (safeStr_(existingData[i][2]) === opts.maDot) {
      const mId = safeStr_(existingData[i][5]).toUpperCase();
      if (mId) existingMemberInCampaign[mId] = true;
    }
  }

  const groupSet = {};
  (opts.nhomList || []).forEach(function(g) { groupSet[normalizeGroupCode_(g)] = true; });

  const today = formatToday_();
  const datePart = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyMMdd');
  const prefix = opts.loaiQuy === 'LIEN_HOAN' ? 'PTLH' : 'PTCLB';
  const customMap = {};
  if (opts.customMemberAmounts && typeof opts.customMemberAmounts === 'object') {
    Object.keys(opts.customMemberAmounts).forEach(function(k) {
      const val = Math.max(0, Math.round(Number(opts.customMemberAmounts[k]) || 0));
      if (val > 0) customMap[safeStr_(k).toUpperCase()] = val;
    });
  }

  let seq = existingData.length;
  const rowsToAdd = [];
  const createdMaPhieus = [];
  let skippedCount = 0;

  const targetClub = normalizeClubCode_(opts.maCLB);
  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    if (m.trangThai !== 'DANG_HOAT_DONG') continue;
    if (targetClub && m.maCLB !== targetClub) continue;
    if (!groupSet[m.maNhom]) continue;
    const mKey = m.maTV.toUpperCase();
    if (existingMemberInCampaign[mKey]) {
      skippedCount++;
      continue;
    }
    seq++;
    const maPhieu = prefix + datePart + String(seq).padStart(4, '0');
    const memberAmount = customMap[mKey] !== undefined ? customMap[mKey] : (Number(opts.soTien) || 0);
    rowsToAdd.push([
      safeSheetCell_(maPhieu),
      today,
      safeSheetCell_(opts.maDot),
      safeSheetCell_(opts.tenDot),
      safeSheetCell_(opts.loaiQuy),
      safeSheetCell_(m.maTV),
      safeSheetCell_(m.hoTen),
      safeSheetCell_(m.maNhom),
      safeSheetCell_(m.email),
      memberAmount,
      'CHUYEN_KHOAN',
      'CHO_THANH_TOAN',
      '',
      '',
      '',
      '',
      safeSheetCell_(opts.ghiChu || ''),
      safeSheetCell_(authUser.hoTen),
      safeSheetCell_(targetClub || m.maCLB)
    ]);
    createdMaPhieus.push(maPhieu);
    existingMemberInCampaign[mKey] = true;
  }

  if (rowsToAdd.length) {
    shRec.getRange(shRec.getLastRow() + 1, 1, rowsToAdd.length, 19).setValues(rowsToAdd);
  }
  return { createdCount: rowsToAdd.length, skippedCount: skippedCount, createdMaPhieus: createdMaPhieus };
}

/* ================= LẬP PHIẾU THU LẺ & XÁC NHẬN THANH TOÁN ================= */

function createReceipt_(authUser, p) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const maDot = safeStr_(p.maDot);
    let maCLB = normalizeClubCode_(p.maCLB) || getDefaultClubCode_(ss);
    let tenDot = safeStr_(p.tenDot);
    let loaiQuy = normalizeFundType_(p.loaiQuy);

    if (maDot) {
      const camp = getCampaignsList_(ss).find(function(c) { return c.maDot === maDot; });
      if (camp) {
        maCLB = camp.maCLB;
        tenDot = camp.tenDot;
        loaiQuy = camp.loaiQuy;
      }
    }
    if (!userCanAccessClub_(authUser, maCLB)) return { ok: false, message: 'Bạn không có quyền tạo phiếu thu cho CLB ' + maCLB + '.' };
    if (!tenDot) tenDot = loaiQuy === 'LIEN_HOAN' ? 'Thu tiền liên hoan lẻ' : 'Thu quỹ CLB lẻ';

    const maTV = safeStr_(p.maTV).toUpperCase();
    const hoTen = safeStr_(p.hoTen);
    const maNhom = normalizeGroupCode_(p.maNhom);
    const email = safeStr_(p.email).toLowerCase();
    const soTien = Math.max(0, Math.round(Number(p.soTien) || 0));
    const phuongThuc = safeStr_(p.phuongThuc) || 'CHUYEN_KHOAN';
    const ghiChu = safeStr_(p.ghiChu);
    const markPaidNow = Boolean(p.markPaidNow);

    if (!hoTen) return { ok: false, message: 'Vui lòng nhập Họ tên người nộp.' };
    if (soTien <= 0) return { ok: false, message: 'Số tiền thu phải lớn hơn 0 VNĐ.' };

    const settings = getSettingsMap_(ss);
    const canPay = canUserConfirmPayment_(authUser, settings);
    const finalPaid = markPaidNow && canPay;

    const shRec = ss.getSheetByName(SHEETS.RECEIPTS);
    const datePart = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyMMdd');
    const prefix = loaiQuy === 'LIEN_HOAN' ? 'PTLH' : 'PTCLB';
    const maPhieu = prefix + datePart + String(shRec.getLastRow() + 1).padStart(4, '0');
    const nowStr = formatNow_();

    shRec.appendRow([
      safeSheetCell_(maPhieu),
      formatToday_(),
      safeSheetCell_(maDot),
      safeSheetCell_(tenDot),
      safeSheetCell_(loaiQuy),
      safeSheetCell_(maTV),
      safeSheetCell_(hoTen),
      safeSheetCell_(maNhom),
      safeSheetCell_(email),
      soTien,
      safeSheetCell_(phuongThuc),
      finalPaid ? 'DA_THANH_TOAN' : 'CHO_THANH_TOAN',
      finalPaid ? nowStr : '',
      finalPaid ? safeSheetCell_(authUser.hoTen + ' (' + authUser.email + ')') : '',
      '',
      '',
      safeSheetCell_(ghiChu),
      safeSheetCell_(authUser.hoTen),
      safeSheetCell_(maCLB)
    ]);

    if (finalPaid) {
      appendPaymentHistoryRow_(ss, {
        maCLB: maCLB,
        maPhieu: maPhieu,
        maDot: maDot,
        tenDot: tenDot,
        loaiQuy: loaiQuy,
        maTV: maTV,
        hoTen: hoTen,
        maNhom: maNhom,
        soTien: soTien,
        kenhGachNo: 'THU_CONG',
        nguoiXacNhan: authUser.hoTen + ' (' + authUser.email + ')',
        maThamChieuNH: phuongThuc === 'TIEN_MAT' ? 'TIEN_MAT' : 'XAC_NHAN_TAY'
      });
    }

    let sentEmailCount = 0;
    let mailQuota;
    if (!finalPaid && Boolean(p.autoSendEmail) && email) {
      const mailRes = sendPaymentEmailsForIdsInternal_(ss, authUser, [maPhieu]);
      sentEmailCount = mailRes.sentCount;
      mailQuota = mailRes.mailQuota;
    }

    let recMsg = finalPaid
      ? ('Đã tạo và xác nhận thanh toán phiếu ' + maPhieu + ' (' + formatMoneyVn_(soTien) + ' đ).')
      : ('Đã tạo phiếu thu ' + maPhieu + ' (Chờ thanh toán).');
    if (!finalPaid && Boolean(p.autoSendEmail)) {
      recMsg += sentEmailCount > 0 ? ' Đã gửi email thông báo đến ' + email + '.' : ' (Chưa gửi email do thiếu địa chỉ email).';
    }

    const resObj = {
      ok: true,
      maPhieu: maPhieu,
      sentEmailCount: sentEmailCount,
      message: recMsg,
      receipts: getReceiptsList_(ss).filter(function(r) { return userCanAccessClub_(authUser, r.maCLB); }),
      paymentHistory: getPaymentHistoryList_(ss).filter(function(h) { return userCanAccessClub_(authUser, h.maCLB); })
    };
    if (mailQuota !== undefined) resObj.mailQuota = mailQuota;
    return resObj;
  } finally {
    lock.releaseLock();
  }
}

function canUserConfirmPayment_(authUser, settings) {
  if (!authUser) return false;
  const role = safeStr_(authUser.vaiTro).toLowerCase();
  if (role === 'admin') return true;
  const rolesRaw = safeStr_(settings.QUYEN_BAM_THANH_TOAN || 'admin,thu_quy').toLowerCase();
  if (rolesRaw.split(/[,;\s]+/).indexOf(role) !== -1) return true;
  const emailsRaw = safeStr_(settings.DS_USER_BAM_THANH_TOAN).toLowerCase();
  if (emailsRaw && emailsRaw.split(/[,;\s\n]+/).indexOf(safeStr_(authUser.email).toLowerCase()) !== -1) return true;
  return false;
}

function confirmReceiptsPayment_(authUser, payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const settings = getSettingsMap_(ss);
  if (!canUserConfirmPayment_(authUser, settings)) {
    return { ok: false, message: 'Tài khoản của bạn chưa được cấp quyền bấm xác nhận thanh toán.' };
  }
  const maPhieus = Array.isArray(payload.maPhieus) ? payload.maPhieus.map(safeStr_).filter(Boolean) : [];
  if (!maPhieus.length) return { ok: false, message: 'Vui lòng chọn ít nhất 1 phiếu cần xác nhận thanh toán.' };

  const targetMap = {};
  maPhieus.forEach(function(id) {
    targetMap[id.toUpperCase()] = { ref: safeStr_(payload.maThamChieuNH) || 'XAC_NHAN_TAY' };
  });

  const actorInfo = {
    channel: 'THU_CONG',
    label: authUser.hoTen + ' (' + authUser.email + ')'
  };
  const res = reconcileReceiptsByMap_(ss, targetMap, actorInfo);
  return {
    ok: true,
    confirmedCount: res.confirmedCount,
    message: 'Đã xác nhận thanh toán thành công ' + res.confirmedCount + ' phiếu thu.',
    receipts: getReceiptsList_(ss),
    paymentHistory: getPaymentHistoryList_(ss)
  };
}

function reconcileReceiptsByMap_(ss, targetMap, actorInfo) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = ss.getSheetByName(SHEETS.RECEIPTS);
    if (!sh || sh.getLastRow() < 2) return { confirmedCount: 0 };
    const data = sh.getDataRange().getValues();
    const nowStr = formatNow_();
    let confirmedCount = 0;

    for (let i = 1; i < data.length; i++) {
      const maPhieu = safeStr_(data[i][0]).toUpperCase();
      if (!targetMap[maPhieu]) continue;
      if (safeStr_(data[i][11]) === 'DA_THANH_TOAN') continue;

      const refCode = safeStr_(targetMap[maPhieu].ref) || '';
      sh.getRange(i + 1, 12, 1, 4).setValues([[
        'DA_THANH_TOAN',
        nowStr,
        safeSheetCell_(actorInfo.label),
        safeSheetCell_(refCode)
      ]]);

      appendPaymentHistoryRow_(ss, {
        maCLB: normalizeClubCode_(data[i][18]) || getDefaultClubCode_(ss),
        maPhieu: safeStr_(data[i][0]),
        maDot: safeStr_(data[i][2]),
        tenDot: safeStr_(data[i][3]),
        loaiQuy: normalizeFundType_(data[i][4]),
        maTV: safeStr_(data[i][5]),
        hoTen: safeStr_(data[i][6]),
        maNhom: normalizeGroupCode_(data[i][7]),
        soTien: Number(data[i][9]) || 0,
        kenhGachNo: actorInfo.channel,
        nguoiXacNhan: actorInfo.label,
        maThamChieuNH: refCode
      });
      confirmedCount++;
    }
    return { confirmedCount: confirmedCount };
  } finally {
    lock.releaseLock();
  }
}

function appendPaymentHistoryRow_(ss, info) {
  const sh = ss.getSheetByName(SHEETS.PAYMENT_HISTORY);
  if (!sh) return;
  const maLS = 'LS' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyMMddHHmmss') + String(Math.floor(10 + Math.random() * 89));
  sh.appendRow([
    safeSheetCell_(maLS),
    formatNow_(),
    safeSheetCell_(info.maPhieu),
    safeSheetCell_(info.maDot),
    safeSheetCell_(info.tenDot),
    safeSheetCell_(info.loaiQuy),
    safeSheetCell_(info.maTV),
    safeSheetCell_(info.hoTen),
    safeSheetCell_(info.maNhom),
    Number(info.soTien) || 0,
    safeSheetCell_(info.kenhGachNo),
    safeSheetCell_(info.nguoiXacNhan),
    safeSheetCell_(info.maThamChieuNH),
    safeSheetCell_(normalizeClubCode_(info.maCLB) || getDefaultClubCode_(ss))
  ]);
}

function updateReceiptAmount_(authUser, payload) {
  const maPhieu = safeStr_(payload.maPhieu).toUpperCase();
  const soTien = Math.max(0, Math.round(Number(payload.soTien) || 0));
  if (!maPhieu) return { ok: false, message: 'Thiếu mã phiếu thu.' };
  if (soTien <= 0) return { ok: false, message: 'Số tiền phải lớn hơn 0 VNĐ.' };

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEETS.RECEIPTS);
  const data = sh.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (safeStr_(data[i][0]).toUpperCase() === maPhieu) {
      const maCLB = normalizeClubCode_(data[i][18]) || getDefaultClubCode_(ss);
      if (!userCanAccessClub_(authUser, maCLB)) {
        return { ok: false, message: 'Bạn không có quyền sửa phiếu thu thuộc CLB ' + maCLB + '.' };
      }
      if (safeStr_(data[i][11]) === 'DA_THANH_TOAN') {
        return { ok: false, message: 'Phiếu ' + maPhieu + ' đã thanh toán, không thể sửa số tiền.' };
      }
      sh.getRange(i + 1, 10).setValue(soTien);
      if (payload.ghiChu !== undefined) {
        sh.getRange(i + 1, 17).setValue(safeSheetCell_(safeStr_(payload.ghiChu)));
      }
      return {
        ok: true,
        message: 'Đã cập nhật số tiền phiếu ' + maPhieu + ' thành ' + formatMoneyVn_(soTien) + ' đ.',
        receipts: getReceiptsList_(ss).filter(function(r) { return userCanAccessClub_(authUser, r.maCLB); })
      };
    }
  }
  return { ok: false, message: 'Không tìm thấy phiếu thu ' + maPhieu + '.' };
}

function deleteReceipt_(authUser, payload) {
  const maPhieu = safeStr_(payload.maPhieu).toUpperCase();
  if (!maPhieu) return { ok: false, message: 'Thiếu mã phiếu thu.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEETS.RECEIPTS);
  const data = sh.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (safeStr_(data[i][0]).toUpperCase() === maPhieu) {
      sh.deleteRow(i + 1);
      return { ok: true, message: 'Đã xóa phiếu thu ' + maPhieu + '.', receipts: getReceiptsList_(ss) };
    }
  }
  return { ok: false, message: 'Không tìm thấy phiếu thu ' + maPhieu + '.' };
}

/* ================= GỬI EMAIL ĐỀ NGHỊ THANH TOÁN ================= */

function buildInvoicePaymentUrl_(settings, webAppUrl, maPhieu, maTV, maCLB) {
  const base = safeStr_(settings.LINK_THANH_TOAN) || safeStr_(webAppUrl);
  if (!base) return '';
  const sep = base.indexOf('?') === -1 ? '?' : '&';
  const qs = [];
  if (maCLB) qs.push('clb=' + encodeURIComponent(maCLB));
  if (maPhieu) qs.push('pay=' + encodeURIComponent(maPhieu));
  if (maTV) qs.push('q=' + encodeURIComponent(maTV));
  return base + sep + qs.join('&');
}

function sendPaymentEmailsForIdsInternal_(ss, authUser, maPhieus) {
  const settings = getSettingsMap_(ss);
  const clubs = getClubsList_(ss);
  const groups = getGroupsList_(ss);
  const campaigns = getCampaignsList_(ss);
  const clubMap = {};
  clubs.forEach(function(c) { clubMap[c.maCLB] = c.tenCLB; });
  const groupMap = {};
  groups.forEach(function(g) { groupMap[g.maCLB + '::' + g.maNhom] = g.tenNhom; groupMap[g.maNhom] = g.tenNhom; });
  const campMap = {};
  campaigns.forEach(function(c) { campMap[c.maDot] = c; });

  let webAppUrl = '';
  try { webAppUrl = ScriptApp.getService().getUrl() || ''; } catch (e) {}

  const shRec = ss.getSheetByName(SHEETS.RECEIPTS);
  const shMail = ss.getSheetByName(SHEETS.EMAIL_LOGS);
  const data = shRec.getDataRange().getValues();
  const targetSet = {};
  (maPhieus || []).forEach(function(id) { targetSet[safeStr_(id).toUpperCase()] = true; });

  const clubName = settings.TEN_CLB || 'CÂU LẠC BỘ';
  const subjTpl = settings.TIEU_DE_MAIL_THANH_TOAN || '[{{TEN_CLB}}] Thông báo đóng {{LOAI_QUY}} - {{TEN_DOT}}';
  const bodyTpl = settings.NOI_DUNG_MAIL_THANH_TOAN || 'Chào {{HO_TEN}},\nMã phiếu: {{MA_PHIEU}}\nSố tiền: {{SO_TIEN}} VNĐ\nLink QR: {{LINK_THANH_TOAN}}';

  let sent = 0;
  let skipped = 0;
  const nowStr = formatNow_();

  for (let i = 1; i < data.length; i++) {
    const maPhieu = safeStr_(data[i][0]);
    if (!targetSet[maPhieu.toUpperCase()]) continue;
    if (safeStr_(data[i][11]) === 'DA_THANH_TOAN') { skipped++; continue; }

    const toEmail = safeStr_(data[i][8]).toLowerCase();
    if (!toEmail || toEmail.indexOf('@') === -1) { skipped++; continue; }

    const maDot = safeStr_(data[i][2]);
    const tenDot = safeStr_(data[i][3]);
    const loaiQuy = normalizeFundType_(data[i][4]);
    const maTV = safeStr_(data[i][5]);
    const hoTen = safeStr_(data[i][6]);
    const maNhom = normalizeGroupCode_(data[i][7]);
    const soTien = Number(data[i][9]) || 0;
    const maCLB = normalizeClubCode_(data[i][18]) || getDefaultClubCode_(ss);
    const camp = campMap[maDot];
    const payUrl = buildInvoicePaymentUrl_(settings, webAppUrl, maPhieu, maTV, maCLB);

    const vars = {
      '{{TEN_CLB}}': clubMap[maCLB] || clubName,
      '{{LOAI_QUY}}': FUND_TYPES[loaiQuy] || loaiQuy,
      '{{TEN_DOT}}': tenDot,
      '{{MA_PHIEU}}': maPhieu,
      '{{HO_TEN}}': hoTen,
      '{{MA_TV}}': maTV,
      '{{TEN_NHOM}}': groupMap[maCLB + '::' + maNhom] || groupMap[maNhom] || maNhom,
      '{{SO_TIEN}}': formatMoneyVn_(soTien),
      '{{HAN_DONG}}': camp && camp.hanDong ? camp.hanDong : 'Theo thông báo CLB',
      '{{LINK_THANH_TOAN}}': payUrl || '(Liên hệ Thủ quỹ để nhận mã QR)'
    };

    const subject = applyTemplateVars_(subjTpl, vars);
    const body = applyTemplateVars_(bodyTpl, vars);

    try {
      MailApp.sendEmail({ to: toEmail, subject: subject, body: body });
      shRec.getRange(i + 1, 16).setValue(nowStr);
      if (shMail) {
        shMail.appendRow([nowStr, safeSheetCell_(toEmail), safeSheetCell_(subject), safeSheetCell_(maPhieu), 'DA_GUI', safeSheetCell_(authUser.email)]);
      }
      sent++;
    } catch (err) {
      if (shMail) {
        shMail.appendRow([nowStr, safeSheetCell_(toEmail), safeSheetCell_(subject), safeSheetCell_(maPhieu), 'LOI: ' + err.message, safeSheetCell_(authUser.email)]);
      }
      skipped++;
    }
  }

  let mailQuota = 0;
  try { mailQuota = MailApp.getRemainingDailyQuota(); } catch (e) {}
  return { sentCount: sent, skippedCount: skipped, mailQuota: mailQuota };
}

function sendPaymentRequestEmails_(authUser, payload) {
  const maPhieus = Array.isArray(payload.maPhieus) ? payload.maPhieus.map(safeStr_).filter(Boolean) : [];
  if (!maPhieus.length) return { ok: false, message: 'Vui lòng chọn ít nhất 1 phiếu chờ thanh toán để gửi email.' };

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const res = sendPaymentEmailsForIdsInternal_(ss, authUser, maPhieus);
  return {
    ok: true,
    sentCount: res.sentCount,
    skippedCount: res.skippedCount,
    mailQuota: res.mailQuota,
    message: 'Đã gửi ' + res.sentCount + ' email thông báo thanh toán' + (res.skippedCount ? (' (bỏ qua ' + res.skippedCount + ' phiếu không có email hoặc đã đóng).') : '.'),
    receipts: getReceiptsList_(ss).filter(function(r) { return userCanAccessClub_(authUser, r.maCLB); })
  };
}

/* ================= CẤU HÌNH HỆ THỐNG ================= */

function saveSettings_(authUser, payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEETS.SETTINGS);
  const data = sh.getDataRange().getValues();
  const keyRowMap = {};
  for (let i = 1; i < data.length; i++) {
    const k = safeStr_(data[i][0]);
    if (k) keyRowMap[k] = i + 1;
  }

  const props = PropertiesService.getScriptProperties();
  if (payload.BANKOPENAPI_API_KEY_INPUT) {
    props.setProperty('CLB_BOA_API_KEY', safeStr_(payload.BANKOPENAPI_API_KEY_INPUT));
  }
  if (payload.BANKOPENAPI_WEBHOOK_SECRET_INPUT) {
    props.setProperty('CLB_BOA_WEBHOOK_SECRET', safeStr_(payload.BANKOPENAPI_WEBHOOK_SECRET_INPUT));
  }

  const allowedKeys = [
    'TEN_CLB', 'GIA_QUY_CLB', 'GIA_LIEN_HOAN',
    'QUYEN_BAM_THANH_TOAN', 'DS_USER_BAM_THANH_TOAN',
    'LINK_THANH_TOAN', 'TIEU_DE_MAIL_THANH_TOAN', 'NOI_DUNG_MAIL_THANH_TOAN',
    'BANKOPENAPI_ENABLED', 'BANKOPENAPI_BASE_URL', 'BANKOPENAPI_BANK_ACCOUNT_ID',
    'NGAN_HANG_BIN', 'NGAN_HANG_TEN', 'NGAN_HANG_STK', 'NGAN_HANG_CHU_TK'
  ];

  allowedKeys.forEach(function(k) {
    if (payload[k] === undefined) return;
    const val = safeStr_(payload[k]);
    if (keyRowMap[k]) {
      sh.getRange(keyRowMap[k], 2).setValue(safeSheetCell_(val));
    } else {
      sh.appendRow([k, safeSheetCell_(val), '']);
    }
  });

  invalidateSettingsCache_();
  const freshSettings = getSettingsMap_(ss, true);
  return {
    ok: true,
    message: 'Đã lưu toàn bộ cấu hình hệ thống.',
    settings: freshSettings,
    bankOpenApiMeta: getBankOpenApiConfigMeta_(freshSettings),
    canConfirmPayment: canUserConfirmPayment_(authUser, freshSettings)
  };
}

/* ================= VIETQR EMVCo & BANKOPENAPI.COM ================= */

function getBankOpenApiSecrets_() {
  const props = PropertiesService.getScriptProperties();
  return {
    apiKey: safeStr_(props.getProperty('CLB_BOA_API_KEY')),
    webhookSecret: safeStr_(props.getProperty('CLB_BOA_WEBHOOK_SECRET'))
  };
}

function getBankOpenApiConfigMeta_(settings) {
  const sec = getBankOpenApiSecrets_();
  const masked = sec.apiKey ? (sec.apiKey.slice(0, 10) + '...' + sec.apiKey.slice(-4)) : '';
  return {
    enabled: safeStr_(settings.BANKOPENAPI_ENABLED) === 'CO',
    hasApiKey: Boolean(sec.apiKey),
    maskedApiKey: masked,
    isSandboxKey: sec.apiKey.indexOf('boa_test_') === 0
  };
}

function callBankOpenApiRest_(method, path, bodyObj, customApiKey, customBaseUrl) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const settings = getSettingsMap_(ss);
  const sec = getBankOpenApiSecrets_();
  const apiKey = safeStr_(customApiKey) || sec.apiKey;
  const baseUrl = (safeStr_(customBaseUrl) || safeStr_(settings.BANKOPENAPI_BASE_URL) || 'https://app.bankopenapi.com/api/v1').replace(/\/+$/, '');
  if (!apiKey) return { ok: false, message: 'Chưa cấu hình API Key BankOpenAPI.' };

  const opts = {
    method: method,
    muteHttpExceptions: true,
    headers: {
      'Authorization': 'Bearer ' + apiKey,
      'Content-Type': 'application/json'
    }
  };
  if (bodyObj) opts.payload = JSON.stringify(bodyObj);

  const resp = UrlFetchApp.fetch(baseUrl + path, opts);
  const code = resp.getResponseCode();
  let json = {};
  try { json = JSON.parse(resp.getContentText() || '{}'); } catch (e) {}
  return { ok: code >= 200 && code < 300, status: code, data: json };
}

function testBankOpenApiConnection_(authUser, payload) {
  const res = callBankOpenApiRest_('get', '/bank-accounts', null, payload.apiKey, payload.baseUrl);
  if (!res.ok) {
    return { ok: false, message: 'Kết nối BankOpenAPI thất bại (HTTP ' + (res.status || 0) + '). Kiểm tra lại API Key.' };
  }
  const items = (res.data && (res.data.data || res.data.items || res.data)) || [];
  return {
    ok: true,
    message: 'Kết nối BankOpenAPI thành công! Tìm thấy ' + (Array.isArray(items) ? items.length : 0) + ' tài khoản ngân hàng.',
    bankAccounts: Array.isArray(items) ? items : []
  };
}

function tlvEmv_(id, value) {
  const s = String(value || '');
  return id + String(s.length).padStart(2, '0') + s;
}

function crc16Ccitt_(str) {
  let crc = 0xffff;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x8000) ? (((crc << 1) ^ 0x1021) & 0xffff) : ((crc << 1) & 0xffff);
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function buildEmvVietQrPayload_(bankBin, accountNumber, amount, content) {
  const bin = safeStr_(bankBin) || '970403';
  const acc = safeStr_(accountNumber).replace(/\s+/g, '');
  const amt = Math.max(0, Math.round(Number(amount) || 0));
  const cleanContent = stripVnAccents_(content || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 25);
  const merchant = tlvEmv_('00', 'A000000727') + tlvEmv_('01', tlvEmv_('00', bin) + tlvEmv_('01', acc)) + tlvEmv_('02', 'QRIBFTTA');
  const payload =
    tlvEmv_('00', '01') +
    tlvEmv_('01', amt > 0 ? '12' : '11') +
    tlvEmv_('38', merchant) +
    tlvEmv_('53', '704') +
    (amt > 0 ? tlvEmv_('54', String(amt)) : '') +
    tlvEmv_('58', 'VN') +
    (cleanContent ? tlvEmv_('62', tlvEmv_('08', cleanContent)) : '') +
    '6304';
  return payload + crc16Ccitt_(payload);
}

function handleBankOpenApiWebhook_(rawBody, eventObj, urlParams) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const shWh = ss.getSheetByName(SHEETS.WEBHOOK_EVENTS);
  const eventId = safeStr_(eventObj.id || (eventObj.data && eventObj.data.id) || generateCryptoHex_(12));
  const eventType = safeStr_(eventObj.type);

  if (eventType === 'webhook.test') {
    return { ok: true, message: 'Webhook CLB nhận tín hiệu test thành công.' };
  }

  const syncRes = syncBankOpenApiPaymentsInternal_(ss, { silent: true });
  if (shWh) {
    shWh.appendRow([eventId, eventType, '', formatNow_(), 'Synced: ' + (syncRes.confirmedCount || 0)]);
  }
  return { ok: true, confirmedCount: syncRes.confirmedCount || 0 };
}

function syncBankOpenApiPaymentsInternal_(ss, opts) {
  const settings = getSettingsMap_(ss);
  if (safeStr_(settings.BANKOPENAPI_ENABLED) !== 'CO') {
    return { ok: true, confirmedCount: 0, message: 'Chế độ BankOpenAPI đang tắt trong Cài đặt.' };
  }
  const res = callBankOpenApiRest_('get', '/transactions?limit=50', null);
  if (!res.ok) {
    return { ok: false, confirmedCount: 0, message: 'Không lấy được giao dịch từ BankOpenAPI.' };
  }
  const txns = (res.data && (res.data.data || res.data.items)) || [];
  if (!Array.isArray(txns) || !txns.length) {
    return { ok: true, confirmedCount: 0, message: 'Chưa có giao dịch mới trên BankOpenAPI.' };
  }

  const receipts = getReceiptsList_(ss).filter(function(r) { return r.trangThai === 'CHO_THANH_TOAN'; });
  const targetMap = {};

  txns.forEach(function(txn) {
    const amt = Math.round(Number(txn.amount || txn.creditAmount || 0));
    if (amt <= 0) return;
    const desc = stripVnAccents_(txn.description || txn.content || txn.reference || '').toUpperCase();
    for (let i = 0; i < receipts.length; i++) {
      const r = receipts[i];
      const code = r.maPhieu.toUpperCase();
      if (desc.indexOf(code) !== -1 && amt >= r.soTien) {
        targetMap[code] = { ref: safeStr_(txn.reference || txn.id || 'BANKOPENAPI') };
        break;
      }
    }
  });

  const keys = Object.keys(targetMap);
  if (!keys.length) {
    return { ok: true, confirmedCount: 0, message: 'Đã kiểm tra BankOpenAPI — chưa khớp thêm phiếu chờ nào.' };
  }
  const recRes = reconcileReceiptsByMap_(ss, targetMap, {
    channel: 'BANKOPENAPI_AUTO',
    label: 'BankOpenAPI Tự động'
  });
  return {
    ok: true,
    confirmedCount: recRes.confirmedCount,
    message: 'Đã gạch nợ tự động ' + recRes.confirmedCount + ' phiếu thu qua BankOpenAPI!'
  };
}

function syncBankOpenApiPaymentsAction_(authUser, payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const res = syncBankOpenApiPaymentsInternal_(ss, { silent: false });
  res.receipts = getReceiptsList_(ss);
  res.paymentHistory = getPaymentHistoryList_(ss);
  return res;
}

/* ================= CỔNG CÔNG KHAI TRA CỨU KHOẢN ĐÓNG & QUÉT MÃ VIETQR ================= */

function publicListClubs_(payload, ctx) {
  const ip = (ctx && ctx.clientIp) ? ctx.clientIp : 'pub';
  const rl = checkRateLimitBucket_('PUB_CLUBS_' + ip, 40, 60);
  if (!rl.allowed) return { ok: false, message: 'Thao tác quá nhanh, vui lòng thử lại sau ít giây.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const settings = getSettingsMap_(ss);
  const clubs = getClubsList_(ss)
    .filter(function(c) { return c.trangThai === 'HOAT_DONG'; })
    .map(function(c) {
      return { maCLB: c.maCLB, tenCLB: c.tenCLB, tenVietTat: c.tenVietTat };
    });
  return {
    ok: true,
    systemName: safeStr_(settings.TEN_CLB) || 'HỆ THỐNG QUỸ CÂU LẠC BỘ',
    clubs: clubs
  };
}

function publicLookupInvoices_(payload, ctx) {
  const ip = (ctx && ctx.clientIp) ? ctx.clientIp : 'pub';
  const rl = checkRateLimitBucket_('PUB_LOOKUP_' + ip, 30, 60);
  if (!rl.allowed) return { ok: false, message: 'Bạn tra cứu quá nhanh, vui lòng đợi vài giây rồi thử lại.' };

  const q = safeStr_(payload.query).toLowerCase();
  const filterClub = normalizeClubCode_(payload.maCLB);
  if (!q || q.length < 2) return { ok: false, message: 'Vui lòng nhập Mã thành viên, Email, Họ tên hoặc Mã phiếu thu.' };

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const clubs = getClubsList_(ss);
  const clubMap = {};
  clubs.forEach(function(c) { clubMap[c.maCLB] = c.tenCLB; });

  const receipts = getReceiptsList_(ss);
  const groups = getGroupsList_(ss);
  const groupMap = {};
  groups.forEach(function(g) {
    groupMap[g.maCLB + '::' + g.maNhom] = g.tenNhom;
    groupMap[g.maNhom] = g.tenNhom;
  });

  const matched = receipts.filter(function(r) {
    if (filterClub && r.maCLB !== filterClub) return false;
    return (
      r.maPhieu.toLowerCase() === q ||
      r.maTV.toLowerCase() === q ||
      (r.email && r.email.toLowerCase() === q) ||
      r.hoTen.toLowerCase().indexOf(q) !== -1
    );
  });

  if (!matched.length) {
    return { ok: false, message: 'Không tìm thấy khoản đóng nào khớp với "' + safeStr_(payload.query) + '".' };
  }

  const unpaid = [];
  const paid = [];
  matched.forEach(function(r) {
    const item = {
      maPhieu: r.maPhieu,
      maCLB: r.maCLB,
      tenCLB: clubMap[r.maCLB] || r.maCLB,
      tenDot: r.tenDot,
      loaiQuy: r.loaiQuy,
      tenLoaiQuy: FUND_TYPES[r.loaiQuy] || r.loaiQuy,
      hoTen: r.hoTen,
      maTV: r.maTV,
      tenNhom: groupMap[r.maCLB + '::' + r.maNhom] || groupMap[r.maNhom] || r.maNhom,
      soTien: r.soTien,
      ngayLap: r.ngayLap,
      ngayThanhToan: r.ngayThanhToan
    };
    if (r.trangThai === 'DA_THANH_TOAN') paid.push(item);
    else unpaid.push(item);
  });

  return {
    ok: true,
    unpaidInvoices: unpaid,
    recentPaidInvoices: paid.slice(0, 8)
  };
}

function publicGetInvoiceQr_(payload, ctx) {
  const ip = (ctx && ctx.clientIp) ? ctx.clientIp : 'pub';
  const rl = checkRateLimitBucket_('PUB_QR_' + ip, 30, 60);
  if (!rl.allowed) return { ok: false, message: 'Thao tác quá nhanh, vui lòng thử lại sau ít giây.' };

  const maPhieu = safeStr_(payload.maPhieu).toUpperCase();
  if (!maPhieu) return { ok: false, message: 'Thiếu mã phiếu thu.' };

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const receipts = getReceiptsList_(ss);
  const rec = receipts.find(function(r) { return r.maPhieu.toUpperCase() === maPhieu; });
  if (!rec) return { ok: false, message: 'Không tìm thấy phiếu thu ' + maPhieu + '.' };
  if (rec.trangThai === 'DA_THANH_TOAN') {
    return { ok: true, alreadyPaid: true, maPhieu: rec.maPhieu, message: 'Phiếu thu ' + rec.maPhieu + ' đã được thanh toán hoàn tất!' };
  }

  const settings = getSettingsMap_(ss);
  const club = getClubsList_(ss).find(function(c) { return c.maCLB === rec.maCLB; });
  const bankBin = safeStr_(club && club.nganHangStk ? club.nganHangBin : '') || safeStr_(settings.NGAN_HANG_BIN) || '970403';
  const bankName = safeStr_(club && club.nganHangStk ? club.nganHangTen : '') || safeStr_(settings.NGAN_HANG_TEN) || 'Sacombank';
  const accountNumber = safeStr_(club && club.nganHangStk ? club.nganHangStk : '') || safeStr_(settings.NGAN_HANG_STK);
  const accountNameRaw = safeStr_(club && club.nganHangStk ? club.nganHangChuTk : '') || safeStr_(settings.NGAN_HANG_CHU_TK) || (club ? club.tenCLB : 'QUY CAU LAC BO');
  const accountName = stripVnAccents_(accountNameRaw).toUpperCase();

  if (!accountNumber) {
    return { ok: false, message: 'Ban Thủ quỹ chưa cấu hình Số tài khoản ngân hàng nhận tiền cho CLB này.' };
  }

  const content = stripVnAccents_(rec.maPhieu + ' ' + (rec.maTV || rec.hoTen)).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 25);
  const qrPayload = buildEmvVietQrPayload_(bankBin, accountNumber, rec.soTien, content);

  return {
    ok: true,
    provider: safeStr_(settings.BANKOPENAPI_ENABLED) === 'CO' ? 'BANKOPENAPI' : 'VIETQR',
    maPhieu: rec.maPhieu,
    maCLB: rec.maCLB,
    tenCLB: club ? club.tenCLB : rec.maCLB,
    tenDot: rec.tenDot,
    tenLoaiQuy: FUND_TYPES[rec.loaiQuy] || rec.loaiQuy,
    bankBin: bankBin,
    bankName: bankName,
    accountNumber: accountNumber,
    accountName: accountName,
    amount: rec.soTien,
    transferContent: content,
    qrPayload: qrPayload
  };
}

function publicCheckInvoicePaid_(payload, ctx) {
  const ip = (ctx && ctx.clientIp) ? ctx.clientIp : 'pub';
  const rl = checkRateLimitBucket_('PUB_CHK_' + ip, 25, 60);
  if (!rl.allowed) return { ok: false, message: 'Vui lòng chờ ít giây trước khi kiểm tra lại.' };

  const maPhieu = safeStr_(payload.maPhieu).toUpperCase();
  if (!maPhieu) return { ok: false, message: 'Thiếu mã phiếu.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  try { syncBankOpenApiPaymentsInternal_(ss, { silent: true }); } catch (e) {}
  const rec = getReceiptsList_(ss).find(function(r) { return r.maPhieu.toUpperCase() === maPhieu; });
  if (!rec) return { ok: false, message: 'Không tìm thấy phiếu thu.' };
  if (rec.trangThai === 'DA_THANH_TOAN') {
    return { ok: true, paid: true, maPhieu: rec.maPhieu, message: 'Đã ghi nhận thanh toán thành công cho phiếu ' + rec.maPhieu + '!' };
  }
  return { ok: true, paid: false, maPhieu: rec.maPhieu, message: 'Chưa ghi nhận giao dịch mới, vui lòng chờ giây lát hoặc báo Thủ quỹ xác nhận.' };
}

/* ================= TIỆN ÍCH CHUNG ================= */

function safeStr_(v) {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

function normalizeClubCode_(v) {
  return stripVnAccents_(safeStr_(v)).toUpperCase().replace(/[^A-Z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
}

function normalizeUserClubScope_(v, role) {
  if (safeStr_(role).toLowerCase() === 'admin') return 'ALL';
  const raw = safeStr_(v).toUpperCase();
  if (!raw || raw === 'ALL') return 'ALL';
  const list = raw.split(/[,;\s]+/).map(function(x) { return normalizeClubCode_(x); }).filter(Boolean);
  return list.length ? Array.from(new Set(list)).join(',') : 'ALL';
}

function userCanAccessClub_(authUser, maCLB) {
  if (!authUser) return false;
  if (safeStr_(authUser.vaiTro).toLowerCase() === 'admin') return true;
  const scope = safeStr_(authUser.maCLB).toUpperCase();
  if (!scope || scope === 'ALL') return true;
  const target = normalizeClubCode_(maCLB);
  if (!target) return true;
  const allowed = scope.split(/[,;\s]+/).map(function(x) { return normalizeClubCode_(x); }).filter(Boolean);
  return allowed.indexOf(target) !== -1;
}

function normalizeGroupCode_(v) {
  return stripVnAccents_(safeStr_(v)).toUpperCase().replace(/[^A-Z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
}

function normalizeFundType_(v) {
  const s = stripVnAccents_(safeStr_(v)).toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  if (s === 'LIEN_HOAN' || s.indexOf('LIEN') !== -1 || s.indexOf('HOAN') !== -1) return 'LIEN_HOAN';
  return 'QUY_CLB';
}

function stripVnAccents_(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function normalizeDateOrText_(val) {
  if (!val) return '';
  if (Object.prototype.toString.call(val) === '[object Date]' && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, Session.getScriptTimeZone(), 'dd/MM/yyyy');
  }
  return safeStr_(val);
}

function formatToday_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy');
}

function formatNow_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm:ss');
}

function formatMoneyVn_(n) {
  return Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function applyTemplateVars_(tpl, vars) {
  let out = String(tpl || '');
  Object.keys(vars).forEach(function(k) {
    out = out.split(k).join(String(vars[k] || ''));
  });
  return out;
}
