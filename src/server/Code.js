/**
 * Code.gs
 * ไฟล์หลักของระบบ (Entry Point)
 * ทำหน้าที่:
 * - doGet(): จัดการ Routing หน้าเว็บตาม parameter ?page=
 * - include(): รวมไฟล์ HTML/CSS/JS เข้าด้วยกัน (แบบ Template)
 * - ฟังก์ชันกลางสำหรับส่งข้อมูล user session ไปยัง Client
 */

// ==================== WEB APP ENTRY POINT ====================

/**
 * ฟังก์ชันหลักที่ Google Apps Script เรียกเมื่อมีการ "GET" มาที่ Web App
 * ทำหน้าที่ 2 อย่างแยกกันตาม parameter:
 * 1. ถ้ามี ?api=... ในการเรียก -> ส่งต่อไปยัง REST API Router (API.gs)
 * 2. ถ้าไม่มี -> แสดงหน้าเว็บตามปกติ (?page=...)
 * @param {Object} e - Event object ที่มี parameter จาก URL
 * @return {HtmlOutput|ContentService.TextOutput} หน้า HTML หรือ JSON response
 */
function doGet(e) {
  try {
    // ---- กรณีที่ 1: เป็นการเรียก REST API ----
    if (e && e.parameter && e.parameter.api) {
      return handleApiGet(e);
    }

    // ---- กรณีที่ 2: เป็นการเปิดหน้าเว็บปกติ ----
    const page = (e && e.parameter && e.parameter.page) ? e.parameter.page : 'login';
    const allowedPages = ['login', 'dashboard', 'products', 'customers', 'orders', 'reports', 'users', 'categories', 'inventory', 'automation'];

    // ป้องกันการเรียกหน้าที่ไม่มีอยู่จริง (Path Traversal / Invalid page)
    const targetPage = allowedPages.includes(page) ? page : 'login';

    // ค้นหา HTML Template (รองรับทั้งการจัดโครงสร้างแบบมี subfolder และแบบเดิม)
    const candidatePaths = [
      'client/views/' + targetPage,
      'views/' + targetPage,
      targetPage
    ];

    let template = null;
    for (let i = 0; i < candidatePaths.length; i++) {
      try {
        template = HtmlService.createTemplateFromFile(candidatePaths[i]);
        break;
      } catch (err) {
        // ลองเส้นทางถัดไป
      }
    }

    if (!template) {
      template = HtmlService.createTemplateFromFile(targetPage);
    }

    // Values are always defined so page templates can safely use them when a
    // page is opened by a normal GET request.
    template.initialSessionJson = 'null';
    template.initialErrorJson = 'null';
    template.passwordChangeTokenJson = 'null';
    const htmlOutput = template.evaluate();

    htmlOutput.setTitle('Sales & Inventory Management System');
    htmlOutput.addMetaTag('viewport', 'width=device-width, initial-scale=1');
    htmlOutput.setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);

    return htmlOutput;
  } catch (error) {
    return HtmlService.createHtmlOutput(
      '<h3>เกิดข้อผิดพลาดในการโหลดหน้าเว็บ</h3><p>' + error.message + '</p>'
    );
  }
}

/**
 * Handles the native, top-level login POST.  A native form submission retains
 * the user's navigation gesture on iOS, unlike an async google.script.run
 * callback inside the Apps Script iframe.
 */
function handleWebFormPost_(e) {
  const params = (e && e.parameter) || {};
  const action = String(params.action || '').trim();

  try {
    if (action === 'login') {
      const result = loginUser(params.username, params.password);
      if (!result.success) {
        return renderPostedPage_('login', { initialErrorJson: toSafeJson_(result.message) });
      }

      if (result.data.requirePasswordChange) {
        return renderPostedPage_('login', {
          passwordChangeTokenJson: toSafeJson_({ token: result.data.token })
        });
      }

      return renderPostedPage_('dashboard', { initialSessionJson: toSafeJson_(result.data) });
    }

    if (action === 'change-password') {
      if (String(params.newPassword || '') !== String(params.confirmPassword || '')) {
        return renderPostedPage_('login', { initialErrorJson: toSafeJson_('รหัสผ่านใหม่และการยืนยันรหัสผ่านไม่ตรงกัน') });
      }
      const result = changeInitialPasswordWithSession_(params.token, params.newPassword);
      if (!result.success) {
        return renderPostedPage_('login', { initialErrorJson: toSafeJson_(result.message) });
      }
      return renderPostedPage_('dashboard', { initialSessionJson: toSafeJson_(result.data) });
    }

    if (action === 'logout') {
      logoutUser(params.token);
      return renderPostedPage_('login', {});
    }

    return renderPostedPage_('login', { initialErrorJson: toSafeJson_('คำขอเข้าสู่ระบบไม่ถูกต้อง') });
  } catch (error) {
    return renderPostedPage_('login', { initialErrorJson: toSafeJson_('ไม่สามารถเข้าสู่ระบบได้: ' + error.message) });
  }
}

function renderPostedPage_(targetPage, data) {
  const candidatePaths = ['client/views/' + targetPage, 'views/' + targetPage, targetPage];
  let template = null;
  for (let i = 0; i < candidatePaths.length; i++) {
    try {
      template = HtmlService.createTemplateFromFile(candidatePaths[i]);
      break;
    } catch (error) {}
  }
  if (!template) throw new Error('ไม่พบหน้าเว็บ: ' + targetPage);

  template.initialSessionJson = data.initialSessionJson || 'null';
  template.initialErrorJson = data.initialErrorJson || 'null';
  template.passwordChangeTokenJson = data.passwordChangeTokenJson || 'null';
  return template.evaluate()
    .setTitle('Sales & Inventory Management System')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function toSafeJson_(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

// ==================== HTML TEMPLATE INCLUDE ====================

/**
 * รวมเนื้อหาของไฟล์ HTML/CSS/JS อื่นเข้ากับไฟล์หลัก
 * ใช้ในไฟล์ HTML ผ่าน syntax: <?!= include('style') ?> หรือ <?!= include('script') ?>
 * @param {string} filename - ชื่อไฟล์ที่ต้องการรวม (ไม่ต้องใส่ .html)
 * @return {string} เนื้อหาของไฟล์นั้นในรูปแบบ string
 */
function include(filename) {
  const candidatePaths = [
    'client/components/' + filename,
    'client/views/' + filename,
    'components/' + filename,
    'views/' + filename,
    filename
  ];

  for (let i = 0; i < candidatePaths.length; i++) {
    try {
      return HtmlService.createTemplateFromFile(candidatePaths[i]).evaluate().getContent();
    } catch (error) {
      try {
        return HtmlService.createHtmlOutputFromFile(candidatePaths[i]).getContent();
      } catch (err) {
        // ลองเส้นทางถัดไป
      }
    }
  }

  Logger.log('include() ผิดพลาด: ไม่พบไฟล์ ' + filename);
  return '<!-- ไม่พบไฟล์: ' + filename + ' -->';
}

// ==================== SCRIPT URL HELPER ====================

/**
 * คืนค่า URL ของ Web App ปัจจุบัน (ใช้สำหรับสร้างลิงก์ภายในระบบ เช่น การ redirect ไปหน้าอื่น)
 * @return {string} URL ของ Web App ที่ deploy อยู่
 */
function getWebAppUrl() {
  try {
    return ScriptApp.getService().getUrl();
  } catch (error) {
    Logger.log('getWebAppUrl ผิดพลาด: ' + error.message);
    return '';
  }
}

// ==================== SYSTEM INFO ====================

/**
 * คืนค่าข้อมูลทั่วไปของระบบ ใช้แสดงในหน้า Dashboard หรือ Footer
 * @return {Object} { appName, version, serverTime }
 */
function getSystemInfo() {
  return {
    appName: 'Sales & Inventory Management System',
    version: '1.0.0',
    serverTime: getCurrentTimestamp_()
  };
}
