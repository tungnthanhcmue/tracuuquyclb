/* ==========================================================================
   CỔNG TRA CỨU & ĐÓNG QUỸ SINH VIÊN ĐỘC LẬP (V2.0)
   Chỉ kết nối 4 API công khai (publicListClubs, publicLookupInvoices,
   publicGetInvoiceQr, publicCheckInvoicePaid) — KHÔNG chứa mã nguồn quản trị.
   ========================================================================== */

let PORTAL_CLUBS = [];
let PORTAL_LOCKED_CLUB = '';
let PORTAL_POLL_TIMER = null;

function pEsc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function pMoney(n) {
  return Math.round(Number(n) || 0).toLocaleString('vi-VN') + ' đ';
}

function pToast(msg, type) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.className = 'toast show' + (type === 'error' ? ' error' : type === 'success' ? ' success' : '');
  clearTimeout(window.__pToastTimer);
  window.__pToastTimer = setTimeout(function() { el.className = 'toast'; }, 3600);
}

function getPortalApiUrl() {
  const cfg = window.CLUB_CONFIG || {};
  const url = String(cfg.GAS_API_URL || '').trim();
  if (url) return url;
  try {
    return String(localStorage.getItem('CLB_GAS_API_URL') || '').trim();
  } catch (e) {
    return '';
  }
}

async function portalApiCall(action, payload) {
  const apiUrl = getPortalApiUrl();
  if (!apiUrl) {
    throw new Error('Cổng tra cứu chưa được cấu hình link kết nối máy chủ (config.js). Vui lòng báo Ban Thủ quỹ.');
  }
  const resp = await fetch(apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: action, payload: payload || {} })
  });
  const text = await resp.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error('Máy chủ phản hồi không đúng định dạng JSON.');
  }
  if (!data || !data.ok) {
    throw new Error((data && data.message) || 'Không thể xử lý yêu cầu.');
  }
  return data;
}

function stopPortalQrPolling() {
  if (PORTAL_POLL_TIMER) {
    clearInterval(PORTAL_POLL_TIMER);
    PORTAL_POLL_TIMER = null;
  }
}

function renderPortalQrSvg(payloadStr) {
  if (!payloadStr) return '<div style="padding:16px;color:var(--danger);">Thiếu dữ liệu VietQR</div>';
  if (typeof qrcode === 'function') {
    try {
      const qr = qrcode(0, 'M');
      qr.addData(payloadStr);
      qr.make();
      return qr.createSvgTag({ cellSize: 5, margin: 3, scalable: true });
    } catch (e) {}
  }
  return '<div style="padding:12px;font-size:12px;word-break:break-all;background:#f8fafc;border-radius:8px;">' + pEsc(payloadStr) + '</div>';
}

function copyPortalText(text, label) {
  if (!navigator.clipboard) {
    pToast('Hãy bôi đen và sao chép thủ công.', 'error');
    return;
  }
  navigator.clipboard.writeText(String(text || '')).then(function() {
    pToast('Đã sao chép ' + (label || 'nội dung') + '!', 'success');
  }).catch(function() {
    pToast('Không thể sao chép tự động.', 'error');
  });
}

async function initPortalClubs(initialClubCode) {
  const sel = document.getElementById('portalClubSelect');
  const banner = document.getElementById('portalLockedClubBanner');
  try {
    const res = await portalApiCall('publicListClubs', {});
    PORTAL_CLUBS = Array.isArray(res.clubs) ? res.clubs : [];
    if (res.systemName) {
      document.getElementById('portalSystemTitle').textContent = res.systemName;
    }
    if (sel) {
      sel.innerHTML = '<option value="">-- Tất cả Câu lạc bộ --</option>' +
        PORTAL_CLUBS.map(function(c) {
          return '<option value="' + pEsc(c.maCLB) + '">' + pEsc(c.tenCLB) + ' (' + pEsc(c.maCLB) + ')</option>';
        }).join('');
    }
    if (initialClubCode) {
      const found = PORTAL_CLUBS.find(function(c) { return c.maCLB.toUpperCase() === initialClubCode.toUpperCase(); });
      if (found) {
        PORTAL_LOCKED_CLUB = found.maCLB;
        if (sel) sel.value = found.maCLB;
        if (banner) {
          banner.innerHTML = '🏢 Đang tra cứu riêng cho: <strong>' + pEsc(found.tenCLB) + '</strong> (' + pEsc(found.maCLB) + ')';
          banner.classList.remove('hidden');
        }
      }
    }
  } catch (err) {
    document.getElementById('portalStatusHint').textContent = err.message;
  }
}

function portalResetSearch() {
  stopPortalQrPolling();
  const input = document.getElementById('portalQueryInput');
  if (input) input.value = '';
  const sel = document.getElementById('portalClubSelect');
  if (sel && !PORTAL_LOCKED_CLUB) sel.value = '';
  document.getElementById('portalResultArea').innerHTML =
    '<div class="portal-empty">Nhập <strong>Mã thành viên</strong>, <strong>Họ tên</strong>, <strong>Email</strong> hoặc <strong>Mã phiếu thu</strong> để kiểm tra các khoản cần đóng và nhận mã VietQR.</div>';
}

async function portalLookupInvoices(forcedQuery) {
  stopPortalQrPolling();
  const input = document.getElementById('portalQueryInput');
  const q = String(forcedQuery != null ? forcedQuery : (input ? input.value : '')).trim();
  const sel = document.getElementById('portalClubSelect');
  const maCLB = sel ? sel.value : PORTAL_LOCKED_CLUB;

  if (!q || q.length < 2) {
    pToast('Vui lòng nhập ít nhất 2 ký tự (Mã TV, Họ tên, Email hoặc Mã phiếu).', 'error');
    return;
  }

  const area = document.getElementById('portalResultArea');
  area.innerHTML = '<div class="portal-empty">Đang tra cứu dữ liệu...</div>';
  try {
    const res = await portalApiCall('publicLookupInvoices', { query: q, maCLB: maCLB });
    const unpaid = res.unpaidInvoices || [];
    const paid = res.recentPaidInvoices || [];
    let html = '';

    if (unpaid.length) {
      html += '<div class="portal-section-title">📌 Khoản chưa thanh toán (' + unpaid.length + ')</div>';
      html += unpaid.map(function(inv) {
        const isParty = inv.loaiQuy === 'LIEN_HOAN';
        const badgeCls = isParty ? 'badge-party' : 'badge-club';
        const qrBoxId = 'portalQr_' + inv.maPhieu.replace(/[^A-Za-z0-9_]/g, '_');
        return (
          '<div class="portal-inv-card">' +
            '<div class="portal-inv-top">' +
              '<div>' +
                '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;">' +
                  '<span class="club-pill">' + pEsc(inv.tenCLB || inv.maCLB) + '</span>' +
                  '<span class="badge ' + badgeCls + '">' + pEsc(inv.tenLoaiQuy) + '</span>' +
                '</div>' +
                '<div class="portal-inv-title">' + pEsc(inv.tenDot) + '</div>' +
                '<div class="portal-inv-meta">' + pEsc(inv.hoTen) + ' • ' + pEsc(inv.maTV) + ' • Nhóm: ' + pEsc(inv.tenNhom) + ' • Mã phiếu: <strong>' + pEsc(inv.maPhieu) + '</strong></div>' +
              '</div>' +
              '<div class="portal-inv-right">' +
                '<div class="portal-inv-amount">' + pMoney(inv.soTien) + '</div>' +
                '<button type="button" class="btn btn-primary btn-sm" onclick="portalLoadQr(\'' + pEsc(inv.maPhieu) + '\', \'' + qrBoxId + '\')">📲 Hiện mã VietQR</button>' +
              '</div>' +
            '</div>' +
            '<div id="' + qrBoxId + '" class="portal-qr-slot"></div>' +
          '</div>'
        );
      }).join('');
    } else {
      html += '<div class="portal-success-banner">✅ Tuyệt vời! Không còn khoản nào chưa thanh toán khớp với thông tin tìm kiếm.</div>';
    }

    if (paid.length) {
      html += '<div class="portal-section-title" style="margin-top:18px;">✅ Lịch sử đã thanh toán gần đây (' + paid.length + ')</div>';
      html += paid.map(function(inv) {
        return (
          '<div class="portal-inv-card paid">' +
            '<div class="portal-inv-top">' +
              '<div>' +
                '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:4px;">' +
                  '<span class="club-pill">' + pEsc(inv.tenCLB || inv.maCLB) + '</span>' +
                  '<span class="badge badge-paid">Đã đóng</span>' +
                '</div>' +
                '<div class="portal-inv-title">' + pEsc(inv.tenDot) + '</div>' +
                '<div class="portal-inv-meta">' + pEsc(inv.hoTen) + ' • ' + pEsc(inv.maPhieu) + ' • Thanh toán: ' + pEsc(inv.ngayThanhToan || 'Đã xác nhận') + '</div>' +
              '</div>' +
              '<div class="portal-inv-amount" style="color:var(--success);">' + pMoney(inv.soTien) + '</div>' +
            '</div>' +
          '</div>'
        );
      }).join('');
    }

    area.innerHTML = html;

    // Nếu người dùng mở trực tiếp bằng mã phiếu duy nhất -> tự mở luôn mã QR
    if (unpaid.length === 1 && unpaid[0].maPhieu.toUpperCase() === q.toUpperCase()) {
      const qrBoxId = 'portalQr_' + unpaid[0].maPhieu.replace(/[^A-Za-z0-9_]/g, '_');
      portalLoadQr(unpaid[0].maPhieu, qrBoxId);
    }
  } catch (err) {
    area.innerHTML = '<div class="portal-empty" style="color:var(--danger);">' + pEsc(err.message) + '</div>';
  }
}

async function portalLoadQr(maPhieu, containerId) {
  stopPortalQrPolling();
  const box = document.getElementById(containerId);
  if (!box) return;
  box.innerHTML = '<div style="padding:14px;text-align:center;color:var(--muted);font-size:13px;">Đang tạo mã VietQR...</div>';
  try {
    const res = await portalApiCall('publicGetInvoiceQr', { maPhieu: maPhieu });
    if (res.alreadyPaid) {
      box.innerHTML = '<div class="portal-success-banner">' + pEsc(res.message) + '</div>';
      return;
    }
    const svgHtml = renderPortalQrSvg(res.qrPayload);
    box.innerHTML =
      '<div class="qr-pay-card">' +
        '<div class="qr-pay-head">' +
          '<strong>QUÉT MÃ VIETQR — ' + pEsc(res.maPhieu) + '</strong>' +
          '<span>' + pEsc(res.tenCLB || '') + '</span>' +
        '</div>' +
        '<div class="qr-pay-grid">' +
          '<div class="qr-svg-box">' + svgHtml + '</div>' +
          '<div class="qr-info-list">' +
            '<div><span>Ngân hàng:</span><strong>' + pEsc(res.bankName) + '</strong></div>' +
            '<div><span>Số tài khoản:</span><strong>' + pEsc(res.accountNumber) + '</strong> <button type="button" class="btn-mini" onclick="copyPortalText(\'' + pEsc(res.accountNumber) + '\', \'STK\')">Copy</button></div>' +
            '<div><span>Chủ tài khoản:</span><strong>' + pEsc(res.accountName) + '</strong></div>' +
            '<div><span>Số tiền:</span><strong style="color:var(--danger);font-size:16px;">' + pMoney(res.amount) + '</strong></div>' +
            '<div><span>Nội dung CK:</span><strong style="color:var(--primary);">' + pEsc(res.transferContent) + '</strong> <button type="button" class="btn-mini" onclick="copyPortalText(\'' + pEsc(res.transferContent) + '\', \'nội dung CK\')">Copy</button></div>' +
            '<div style="margin-top:10px;">' +
              '<button type="button" class="btn btn-success btn-sm" onclick="portalCheckPaid(\'' + pEsc(res.maPhieu) + '\', \'' + pEsc(containerId) + '\', false)">🔄 Kiểm tra đã vào tiền chưa</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    if (res.provider === 'BANKOPENAPI') {
      PORTAL_POLL_TIMER = setInterval(function() {
        portalCheckPaid(res.maPhieu, containerId, true);
      }, 15000);
    }
  } catch (err) {
    box.innerHTML = '<div style="padding:12px;color:var(--danger);font-size:13px;">' + pEsc(err.message) + '</div>';
  }
}

async function portalCheckPaid(maPhieu, containerId, silent) {
  try {
    const res = await portalApiCall('publicCheckInvoicePaid', { maPhieu: maPhieu });
    if (res.paid) {
      stopPortalQrPolling();
      const box = document.getElementById(containerId);
      if (box) box.innerHTML = '<div class="portal-success-banner">🎉 ' + pEsc(res.message) + '</div>';
      pToast(res.message, 'success');
    } else if (!silent) {
      pToast(res.message, '');
    }
  } catch (err) {
    if (!silent) pToast(err.message, 'error');
  }
}

document.addEventListener('DOMContentLoaded', async function() {
  const input = document.getElementById('portalQueryInput');
  if (input) {
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') portalLookupInvoices();
    });
  }
  const urlParams = new URLSearchParams(window.location.search || '');
  const boot = window.__GAS_BOOT_PARAMS__ || {};
  const clbParam = urlParams.get('clb') || urlParams.get('maCLB') || boot.clb || '';
  const payParam = urlParams.get('pay') || urlParams.get('maPhieu') || boot.pay || '';
  const qParam = urlParams.get('q') || urlParams.get('maTV') || boot.q || '';

  await initPortalClubs(clbParam);

  const autoQuery = payParam || qParam;
  if (autoQuery) {
    if (input) input.value = autoQuery;
    portalLookupInvoices(autoQuery);
  }
});
