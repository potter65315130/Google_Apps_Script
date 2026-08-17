/**
 * Trigger.gs
 * ระบบ Automation ที่ทำงานอัตโนมัติตามเวลาที่กำหนด (Time-driven Triggers)
 * ประกอบด้วย:
 * - installAutomationTriggers / reinstallAutomationTriggers: ติดตั้ง Trigger อย่างปลอดภัย
 * - getAutomationTriggerStatus: ตรวจสอบสถานะ Trigger ที่ติดตั้งแล้ว
 * - sendDailySalesReportEmail_: ส่งรายงานยอดขายประจำวันทาง Email (ทำงานอัตโนมัติทุกเช้า)
 * - backupDataToGoogleDrive_: สำรองข้อมูล Spreadsheet ทั้งหมดลง Google Drive (ทำงานอัตโนมัติทุกคืน)
 */

// ==================== CONFIGURATION ====================

/**
 * อีเมลปลายทางที่จะรับรายงานยอดขายประจำวันอัตโนมัติ (legacy fallback)
 * Phase F จะย้ายไป ScriptProperties: AUTOMATION_REPORT_EMAIL
 */
const REPORT_RECIPIENT_EMAIL = 'your-email@example.com';

/** ชั่วโมงที่ต้องการให้ส่งรายงานยอดขายประจำวัน (24 ชั่วโมง, Asia/Bangkok) */
const DAILY_REPORT_HOUR = 8; // 08:00 น.

/** ชั่วโมงที่ต้องการให้สำรองข้อมูลอัตโนมัติ */
const DAILY_BACKUP_HOUR = 23; // 23:00 น.

/** Handler functions ที่ระบบ Automation ใช้ — ลบ/ตรวจสอบเฉพาะรายการนี้เท่านั้น */
const AUTOMATION_HANDLER_NAMES = [
  'sendDailySalesReportEmail_',
  'backupDataToGoogleDrive_'
];

/** ScriptProperties keys สำหรับ Automation configuration */
const AUTOMATION_PROPERTY_KEYS = {
  REPORT_EMAIL: 'AUTOMATION_REPORT_EMAIL',
  BACKUP_RETENTION_DAYS: 'AUTOMATION_BACKUP_RETENTION_DAYS',
  DAILY_REPORT_ENABLED: 'AUTOMATION_DAILY_REPORT_ENABLED',
  BACKUP_ENABLED: 'AUTOMATION_BACKUP_ENABLED'
};

// ==================== SCRIPT PROPERTIES HELPERS ====================

function getAutomationProperties_() {
  return PropertiesService.getScriptProperties();
}

function getAutomationProperty_(key, defaultValue) {
  const value = getAutomationProperties_().getProperty(key);
  if (value === null || value === undefined || String(value).trim() === '') {
    return defaultValue !== undefined ? defaultValue : null;
  }
  return value;
}

function setAutomationProperty_(key, value) {
  getAutomationProperties_().setProperty(key, String(value));
}

/** ค่า default = enabled (true) ถ้ายังไม่เคยตั้งค่า */
function isAutomationFeatureEnabled_(propertyKey) {
  const raw = getAutomationProperty_(propertyKey, 'true');
  return String(raw).trim().toLowerCase() !== 'false';
}

// ==================== TRIGGER MANAGEMENT (INTERNAL) ====================

function isAutomationHandler_(handlerName) {
  return AUTOMATION_HANDLER_NAMES.indexOf(handlerName) !== -1;
}

function findAutomationTriggersForHandler_(handlerName) {
  return ScriptApp.getProjectTriggers().filter(function (trigger) {
    return trigger.getHandlerFunction() === handlerName;
  });
}

function hasAutomationTrigger_(handlerName) {
  return findAutomationTriggersForHandler_(handlerName).length > 0;
}

function describeAutomationTrigger_(trigger) {
  return {
    triggerId: trigger.getUniqueId(),
    handlerFunction: trigger.getHandlerFunction(),
    triggerSource: String(trigger.getTriggerSource()),
    eventType: String(trigger.getEventType())
  };
}

/**
 * ลบ Trigger เฉพาะของ Automation handlers ที่อนุญาต
 * @return {number} จำนวน Trigger ที่ลบ
 */
function removeAutomationTriggers_() {
  const triggers = ScriptApp.getProjectTriggers().filter(function (trigger) {
    return isAutomationHandler_(trigger.getHandlerFunction());
  });
  triggers.forEach(function (trigger) {
    ScriptApp.deleteTrigger(trigger);
  });
  Logger.log('ลบ Automation Trigger จำนวน ' + triggers.length + ' รายการ');
  return triggers.length;
}

/**
 * ลบ Trigger ซ้ำ (ถ้ามีมากกว่า 1) แล้วสร้างใหม่ถ้ายังไม่มี
 * @return {{ created: boolean, skipped: boolean, deduplicated: number }}
 */
function ensureAutomationTrigger_(handlerName, hour) {
  if (!isAutomationHandler_(handlerName)) {
    throw new Error('Handler ไม่ได้รับอนุญาต: ' + handlerName);
  }

  const existing = findAutomationTriggersForHandler_(handlerName);
  if (existing.length === 1) {
    return { created: false, skipped: true, deduplicated: 0 };
  }

  let deduplicated = 0;
  if (existing.length > 1) {
    deduplicated = existing.length;
    existing.forEach(function (trigger) {
      ScriptApp.deleteTrigger(trigger);
    });
  }

  ScriptApp.newTrigger(handlerName)
    .timeBased()
    .atHour(hour)
    .everyDays(1)
    .create();

  return { created: true, skipped: false, deduplicated: deduplicated };
}

function installAutomationTriggersInternal_() {
  return {
    dailyReport: ensureAutomationTrigger_('sendDailySalesReportEmail_', DAILY_REPORT_HOUR),
    backup: ensureAutomationTrigger_('backupDataToGoogleDrive_', DAILY_BACKUP_HOUR)
  };
}

function buildAutomationTriggerStatusPayload_() {
  const timezone = Session.getScriptTimeZone();
  const automations = [
    {
      id: 'DAILY_SALES_REPORT',
      name: 'Daily Sales Report',
      description: 'ส่งรายงานยอดขายประจำวันทาง Email',
      handlerFunction: 'sendDailySalesReportEmail_',
      scheduleHour: DAILY_REPORT_HOUR,
      schedule: 'Every day ' + String(DAILY_REPORT_HOUR).padStart(2, '0') + ':00',
      timezone: timezone,
      installed: hasAutomationTrigger_('sendDailySalesReportEmail_'),
      enabled: isAutomationFeatureEnabled_(AUTOMATION_PROPERTY_KEYS.DAILY_REPORT_ENABLED),
      triggers: findAutomationTriggersForHandler_('sendDailySalesReportEmail_').map(describeAutomationTrigger_)
    },
    {
      id: 'SPREADSHEET_BACKUP',
      name: 'Spreadsheet Backup',
      description: 'สำรองข้อมูล Spreadsheet ลง Google Drive',
      handlerFunction: 'backupDataToGoogleDrive_',
      scheduleHour: DAILY_BACKUP_HOUR,
      schedule: 'Every day ' + String(DAILY_BACKUP_HOUR).padStart(2, '0') + ':00',
      timezone: timezone,
      installed: hasAutomationTrigger_('backupDataToGoogleDrive_'),
      enabled: isAutomationFeatureEnabled_(AUTOMATION_PROPERTY_KEYS.BACKUP_ENABLED),
      triggers: findAutomationTriggersForHandler_('backupDataToGoogleDrive_').map(describeAutomationTrigger_)
    }
  ];

  return {
    timezone: timezone,
    automations: automations,
    allInstalled: automations.every(function (item) { return item.installed; }),
    installedCount: automations.filter(function (item) { return item.installed; }).length
  };
}

function buildInstallTriggerMessage_(results) {
  const parts = [];
  if (results.dailyReport.created) {
    parts.push('Daily Sales Report: ติดตั้งใหม่');
  } else if (results.dailyReport.skipped) {
    parts.push('Daily Sales Report: มี Trigger อยู่แล้ว');
  }
  if (results.dailyReport.deduplicated > 0) {
    parts.push('Daily Sales Report: ลบ Trigger ซ้ำ ' + results.dailyReport.deduplicated + ' รายการ');
  }
  if (results.backup.created) {
    parts.push('Spreadsheet Backup: ติดตั้งใหม่');
  } else if (results.backup.skipped) {
    parts.push('Spreadsheet Backup: มี Trigger อยู่แล้ว');
  }
  if (results.backup.deduplicated > 0) {
    parts.push('Spreadsheet Backup: ลบ Trigger ซ้ำ ' + results.backup.deduplicated + ' รายการ');
  }
  return parts.join(' | ');
}

// ==================== TRIGGER MANAGEMENT (PUBLIC API) ====================

/**
 * ดึงสถานะ Trigger ของ Automation ทั้งหมด
 * @param {string} token - Session token (ต้องมี Automation:view)
 */
function getAutomationTriggerStatus(token) {
  try {
    requirePermission_(token, 'Automation', 'view');
    const data = buildAutomationTriggerStatusPayload_();
    return buildResponse_(true, data, 'ดึงสถานะ Trigger สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

/**
 * ติดตั้ง Trigger ที่ยังไม่มี — ไม่ลบ Trigger ที่ทำงานอยู่แล้ว
 * ถ้าพบ Trigger ซ้ำจะ deduplicate ให้เหลือ 1 รายการ
 * @param {string} token - Session token (ต้องมี Automation:manage)
 */
function installAutomationTriggers(token) {
  try {
    const session = requirePermission_(token, 'Automation', 'manage');
    const results = installAutomationTriggersInternal_();
    const status = buildAutomationTriggerStatusPayload_();

    writeRequiredAuditLog_(session.username, 'INSTALL_AUTOMATION_TRIGGERS', {
      results: results,
      installedCount: status.installedCount
    });

    return buildResponse_(true, {
      results: results,
      status: status
    }, buildInstallTriggerMessage_(results));
  } catch (error) {
    Logger.log('ติดตั้ง Trigger ล้มเหลว: ' + error.message);
    return buildResponse_(false, null, error.message);
  }
}

/**
 * ติดตั้ง Trigger ใหม่ทั้งหมด — ลบเฉพาะ Automation triggers ก่อนสร้างใหม่
 * @param {string} token - Session token (ต้องมี Automation:manage)
 */
function reinstallAutomationTriggers(token) {
  try {
    const session = requirePermission_(token, 'Automation', 'manage');
    const removedCount = removeAutomationTriggers_();
    const results = installAutomationTriggersInternal_();
    const status = buildAutomationTriggerStatusPayload_();

    writeRequiredAuditLog_(session.username, 'REINSTALL_AUTOMATION_TRIGGERS', {
      removedCount: removedCount,
      results: results,
      installedCount: status.installedCount
    });

    return buildResponse_(true, {
      removedCount: removedCount,
      results: results,
      status: status
    }, 'ติดตั้ง Trigger ใหม่สำเร็จ (ลบเดิม ' + removedCount + ' รายการ)');
  } catch (error) {
    Logger.log('ติดตั้ง Trigger ใหม่ล้มเหลว: ' + error.message);
    return buildResponse_(false, null, error.message);
  }
}

/**
 * @deprecated ใช้ installAutomationTriggers หรือ reinstallAutomationTriggers แทน
 * คงไว้เพื่อ backward compatibility — ทำงานเหมือน reinstallAutomationTriggers
 */
function setupDailyTriggers(token) {
  return reinstallAutomationTriggers(token);
}

// ==================== AUTOMATION STATUS (CONFIG) ====================

/** Log actions ที่นับเป็น Automation execution event (ไม่รวม Install/Reinstall ของ Admin) */
const AUTOMATION_EXECUTION_LOG_ACTIONS = {
  DAILY_SALES_REPORT: [
    'SEND_DAILY_REPORT',
    'SEND_DAILY_REPORT_ERROR',
    'SEND_DAILY_REPORT_SKIP',
    'SEND_DAILY_REPORT_DISABLED'
  ],
  SPREADSHEET_BACKUP: [
    'BACKUP_DATA',
    'BACKUP_DATA_ERROR',
    'BACKUP_DATA_DISABLED'
  ]
};

/** Map Log Action → UI Status label */
const AUTOMATION_ACTION_STATUS_MAP = {
  SEND_DAILY_REPORT: 'Success',
  SEND_DAILY_REPORT_ERROR: 'Error',
  SEND_DAILY_REPORT_SKIP: 'Skipped',
  SEND_DAILY_REPORT_DISABLED: 'Disabled',
  BACKUP_DATA: 'Success',
  BACKUP_DATA_ERROR: 'Error',
  BACKUP_DATA_DISABLED: 'Disabled'
};

// ==================== AUTOMATION STATUS (INTERNAL) ====================

function getAutomationExecutionLogs_() {
  try {
    return sheetToObjects_(SHEET_NAMES.LOGS).filter(function (log) {
      return String(log.User || '').trim() === 'SYSTEM_AUTOMATION';
    });
  } catch (error) {
    Logger.log('getAutomationExecutionLogs_ ผิดพลาด: ' + error.message);
    return [];
  }
}

function getAutomationExecutionActions_(automationId) {
  return AUTOMATION_EXECUTION_LOG_ACTIONS[automationId] || [];
}

/**
 * หา Log execution ล่าสุดของ Automation ที่ระบุ (เฉพาะ SYSTEM_AUTOMATION + action ที่เกี่ยวข้อง)
 * @param {string} automationId
 * @param {Array<Object>} logs
 * @return {Object|null}
 */
function getLatestAutomationLogEntry_(automationId, logs) {
  const allowedActions = getAutomationExecutionActions_(automationId);
  if (allowedActions.length === 0) return null;

  const matches = (logs || []).filter(function (log) {
    return allowedActions.indexOf(String(log.Action || '').trim()) !== -1;
  });

  if (matches.length === 0) return null;

  matches.sort(function (a, b) {
    return new Date(b.Timestamp) - new Date(a.Timestamp);
  });

  return matches[0];
}

/**
 * Map Log Action เป็น Status label
 * @param {string} action
 * @return {string|null}
 */
function mapAutomationActionToStatus_(action) {
  return AUTOMATION_ACTION_STATUS_MAP[String(action || '').trim()] || null;
}

/**
 * แปลง Log entry เป็น lastRun / lastStatus / lastError
 * lastError แสดงเฉพาะเมื่อ event ล่าสุดเป็น Error
 * @param {Object|null} logEntry
 * @return {{ lastRun: (*|null), lastStatus: (string|null), lastError: (string|null) }}
 */
function resolveAutomationLogFields_(logEntry) {
  if (!logEntry) {
    return { lastRun: null, lastStatus: null, lastError: null };
  }

  const lastStatus = mapAutomationActionToStatus_(logEntry.Action);
  const lastError = lastStatus === 'Error' ? String(logEntry.Detail || '').trim() : null;

  return {
    lastRun: logEntry.Timestamp || null,
    lastStatus: lastStatus,
    lastError: lastError || null
  };
}

function getAutomationReportRecipientEmail_() {
  const fromProperty = getAutomationProperty_(AUTOMATION_PROPERTY_KEYS.REPORT_EMAIL, null);
  const email = fromProperty || REPORT_RECIPIENT_EMAIL;
  return String(email || '').trim();
}

function isAutomationReportEmailConfigured_() {
  const email = getAutomationReportRecipientEmail_();
  if (!email || email === 'your-email@example.com') return false;
  return isValidEmail_(email);
}

/**
 * UI Status: Not Installed | Enabled | Disabled | Error
 * @param {boolean} installed
 * @param {boolean} enabled
 * @param {boolean} driveAuthorized
 * @param {string} automationId
 * @return {string}
 */
function resolveAutomationUiStatus_(installed, enabled, driveAuthorized, automationId) {
  if (!installed) return 'Not Installed';
  if (automationId === 'SPREADSHEET_BACKUP' && !driveAuthorized) return 'Error';
  if (!enabled) return 'Disabled';
  return 'Enabled';
}

function resolveAutomationWarning_(automationId, installed, enabled) {
  if (automationId !== 'DAILY_SALES_REPORT') return null;
  if (!installed || !enabled) return null;
  if (isAutomationReportEmailConfigured_()) return null;
  return 'ยังไม่ได้ตั้งค่าอีเมลผู้รับรายงาน';
}

function getAutomationRetentionDays_() {
  const raw = getAutomationProperty_(AUTOMATION_PROPERTY_KEYS.BACKUP_RETENTION_DAYS, '30');
  const days = Number(raw);
  return (!isNaN(days) && days > 0) ? days : 30;
}

function checkDriveAuthorization_() {
  try {
    const authInfo = ScriptApp.getAuthorizationInfo(ScriptApp.AuthMode.FULL);
    if (authInfo.getAuthorizationStatus() === ScriptApp.AuthorizationStatus.REQUIRED) {
      return { authorized: false, error: 'AUTHORIZATION_STATUS_REQUIRED' };
    }
    return { authorized: true, error: null };
  } catch (error) {
    return { authorized: false, error: error.message };
  }
}

/**
 * รวม Trigger status (Phase A) + Log status + Settings สำหรับ UI
 * @return {Object}
 */
function buildAutomationStatusPayload_() {
  const triggerPayload = buildAutomationTriggerStatusPayload_();
  const executionLogs = getAutomationExecutionLogs_();
  const driveAuthCheck = checkDriveAuthorization_();
  const driveAuthorized = driveAuthCheck.authorized;

  const automations = triggerPayload.automations.map(function (item) {
    const latestLog = getLatestAutomationLogEntry_(item.id, executionLogs);
    const logFields = resolveAutomationLogFields_(latestLog);
    const warning = resolveAutomationWarning_(item.id, item.installed, item.enabled);
    const uiStatus = resolveAutomationUiStatus_(item.installed, item.enabled, driveAuthorized, item.id);

    const statusItem = {
      id: item.id,
      name: item.name,
      description: item.description,
      schedule: item.schedule,
      timezone: item.timezone,
      installed: item.installed,
      enabled: item.enabled,
      status: uiStatus,
      warning: warning,
      lastRun: logFields.lastRun,
      lastStatus: logFields.lastStatus,
      lastError: logFields.lastError
    };

    // หากเป็น Backup และยังไม่ได้ Authorize Drive ให้แสดง Error ชัดเจนใน UI
    if (item.id === 'SPREADSHEET_BACKUP' && item.installed && !driveAuthorized) {
      statusItem.lastStatus = 'Error';
      statusItem.lastError = 'Drive Auth Failed: ' + driveAuthCheck.error + ' กรุณารัน authorizeAutomation() และ Deploy New Version';
    }

    if (item.id === 'DAILY_SALES_REPORT') {
      statusItem.recipientEmail = isAutomationReportEmailConfigured_()
        ? getAutomationReportRecipientEmail_()
        : null;
    }

    if (item.id === 'SPREADSHEET_BACKUP') {
      statusItem.backupFolder = 'SIMS_Backups';
      statusItem.retentionDays = getAutomationRetentionDays_();
    }

    return statusItem;
  });

  return {
    timezone: triggerPayload.timezone,
    allInstalled: triggerPayload.allInstalled,
    installedCount: triggerPayload.installedCount,
    automations: automations
  };
}

// ==================== AUTOMATION STATUS (PUBLIC API) ====================

/**
 * ดึงสถานะ Automation ทั้งหมด (Trigger + Enabled + Last Run จาก Logs)
 * @param {string} token - Session token (ต้องมี Automation:view)
 */
function getAutomationStatus(token) {
  try {
    requirePermission_(token, 'Automation', 'view');
    const data = buildAutomationStatusPayload_();
    return buildResponse_(true, data, 'ดึงสถานะ Automation สำเร็จ');
  } catch (error) {
    Logger.log('getAutomationStatus ผิดพลาด: ' + error.message);
    return buildResponse_(false, null, error.message);
  }
}


/**
 * ส่งรายงานสรุปยอดขายของ "เมื่อวาน" ไปยังอีเมลที่กำหนด
 * ถูกเรียกอัตโนมัติทุกวันตามเวลาที่ตั้งไว้ใน setupDailyTriggers()
 * สามารถเรียกด้วยมือเพื่อทดสอบได้เช่นกัน
 */
function sendDailySalesReportEmail_() {
  try {
    if (!isAutomationFeatureEnabled_(AUTOMATION_PROPERTY_KEYS.DAILY_REPORT_ENABLED)) {
      Logger.log('Daily Sales Report automation is disabled — skipping');
      writeLog_('SYSTEM_AUTOMATION', 'SEND_DAILY_REPORT_DISABLED', 'Automation ถูกปิดใช้งาน — ข้ามการส่งรายงาน');
      return;
    }

    // ---- Guard: ตรวจสอบว่าตั้งค่าอีเมลผู้รับแล้วหรือยัง ----
    const recipientEmail = getAutomationReportRecipientEmail_();
    if (!recipientEmail || recipientEmail === 'your-email@example.com' || !isValidEmail_(recipientEmail)) {
      Logger.log('⚠️ ยังไม่ได้ตั้งค่าอีเมลผู้รับที่ถูกต้อง — ข้ามการส่งอีเมลรายงาน');
      writeLog_('SYSTEM_AUTOMATION', 'SEND_DAILY_REPORT_SKIP', 'ยังไม่ได้ตั้งค่าอีเมลผู้รับที่ถูกต้อง กรุณาตั้งค่าผ่าน Automation Settings');
      return;
    }

    const timezone = Session.getScriptTimeZone();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = Utilities.formatDate(yesterday, timezone, 'yyyy-MM-dd');

    const orders = sheetToObjects_(SHEET_NAMES.ORDERS)
      .filter(o => String(o.Status).trim() !== 'Cancelled')
      .filter(o => {
        const orderDateStr = Utilities.formatDate(new Date(o.OrderDate), timezone, 'yyyy-MM-dd');
        return orderDateStr === yesterdayStr;
      });

    const totalOrders = orders.length;
    const totalSales = orders.reduce((sum, o) => sum + (Number(o.TotalAmount) || 0), 0);

    // ---- ดึงสินค้าใกล้หมดสต็อก แนบไปในอีเมลด้วย ----
    const products = sheetToObjects_(SHEET_NAMES.PRODUCTS).filter(p => String(p.Status).trim() === 'Active');
    const lowStockProducts = products.filter(p => Number(p.Stock) <= Number(p.MinStock));

    // ---- สร้างเนื้อหาอีเมลแบบ HTML ----
    let htmlBody = `
      <div style="font-family: 'Segoe UI', sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: #2563eb; color: white; padding: 20px; border-radius: 10px 10px 0 0;">
          <h2 style="margin: 0;">📊 รายงานยอดขายประจำวัน</h2>
          <p style="margin: 5px 0 0 0; opacity: 0.9;">วันที่ ${formatDateThai_(yesterdayStr)}</p>
        </div>
        <div style="padding: 20px; border: 1px solid #e2e8f0; border-top: none;">
          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 10px; background: #f1f5f9; border-radius: 8px;">
                <strong>จำนวนออเดอร์ทั้งหมด:</strong> ${totalOrders} รายการ
              </td>
            </tr>
            <tr><td style="height: 10px;"></td></tr>
            <tr>
              <td style="padding: 10px; background: #f0fdf4; border-radius: 8px;">
                <strong>ยอดขายรวม:</strong> ${totalSales.toLocaleString('th-TH', { minimumFractionDigits: 2 })} บาท
              </td>
            </tr>
          </table>
    `;

    if (lowStockProducts.length > 0) {
      htmlBody += `
          <h4 style="margin-top: 20px; color: #dc2626;">⚠️ สินค้าใกล้หมดสต็อก (${lowStockProducts.length} รายการ)</h4>
          <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
            <tr style="background: #f1f5f9;">
              <th style="padding: 8px; text-align: left; border-bottom: 1px solid #e2e8f0;">สินค้า</th>
              <th style="padding: 8px; text-align: right; border-bottom: 1px solid #e2e8f0;">คงเหลือ</th>
              <th style="padding: 8px; text-align: right; border-bottom: 1px solid #e2e8f0;">ขั้นต่ำ</th>
            </tr>
      `;
      lowStockProducts.forEach(p => {
        htmlBody += `
            <tr>
              <td style="padding: 8px; border-bottom: 1px solid #f1f5f9;">${p.ProductName}</td>
              <td style="padding: 8px; text-align: right; border-bottom: 1px solid #f1f5f9; color: #dc2626; font-weight: bold;">${p.Stock}</td>
              <td style="padding: 8px; text-align: right; border-bottom: 1px solid #f1f5f9;">${p.MinStock}</td>
            </tr>
        `;
      });
      htmlBody += `</table>`;
    }

    htmlBody += `
          <p style="margin-top: 20px; color: #64748b; font-size: 12px;">
            อีเมลนี้ถูกส่งอัตโนมัติจากระบบ Sales & Inventory Management System
          </p>
        </div>
      </div>
    `;

    MailApp.sendEmail({
      to: recipientEmail,
      subject: '📊 รายงานยอดขายประจำวัน ' + formatDateThai_(yesterdayStr),
      htmlBody: htmlBody
    });

    writeLog_('SYSTEM_AUTOMATION', 'SEND_DAILY_REPORT', 'ส่งรายงานยอดขายวันที่ ' + yesterdayStr + ' ไปยัง ' + recipientEmail);
    Logger.log('ส่งรายงานยอดขายประจำวันสำเร็จ ไปยัง: ' + recipientEmail);

  } catch (error) {
    Logger.log('ส่งรายงานยอดขายประจำวันล้มเหลว: ' + error.message);
    writeLog_('SYSTEM_AUTOMATION', 'SEND_DAILY_REPORT_ERROR', error.message);
  }
}

// ==================== AUTOMATIC BACKUP ====================

/**
 * สำรองข้อมูล Spreadsheet ทั้งหมดของระบบ โดยสร้างสำเนา (Copy) เก็บไว้ในโฟลเดอร์เฉพาะบน Google Drive
 * ถูกเรียกอัตโนมัติทุกวันตามเวลาที่ตั้งไว้ใน setupDailyTriggers()
 * ระบบจะเก็บไฟล์สำรองย้อนหลังไว้สูงสุด 30 วัน แล้วลบไฟล์เก่าที่เกินอายุทิ้งอัตโนมัติ
 */
function backupDataToGoogleDrive_() {
  try {
    if (!isAutomationFeatureEnabled_(AUTOMATION_PROPERTY_KEYS.BACKUP_ENABLED)) {
      Logger.log('Spreadsheet Backup automation is disabled — skipping');
      writeLog_('SYSTEM_AUTOMATION', 'BACKUP_DATA_DISABLED', 'Automation ถูกปิดใช้งาน — ข้ามการสำรองข้อมูล');
      return buildResponse_(false, null, 'Automation ถูกปิดใช้งาน');
    }

    const timezone = Session.getScriptTimeZone();
    const dateStr = Utilities.formatDate(new Date(), timezone, 'yyyy-MM-dd_HHmmss');
    const backupFileName = 'SIMS_Backup_' + dateStr;

    const originalFile = DriveApp.getFileById(SPREADSHEET_ID);
    const backupFolder = getOrCreateBackupFolder_();

    const backupFile = originalFile.makeCopy(backupFileName, backupFolder);

    writeLog_('SYSTEM_AUTOMATION', 'BACKUP_DATA', 'สำรองข้อมูลสำเร็จ: ' + backupFileName);
    Logger.log('สำรองข้อมูลสำเร็จ: ' + backupFile.getUrl());

    // ---- ลบไฟล์สำรองที่เก่ากว่ากำหนดทิ้ง เพื่อประหยัดพื้นที่ Google Drive ----
    cleanupOldBackups_(backupFolder, getAutomationRetentionDays_());

    return buildResponse_(true, { fileUrl: backupFile.getUrl() }, 'สำรองข้อมูลสำเร็จ');

  } catch (error) {
    Logger.log('สำรองข้อมูลล้มเหลว: ' + error.message);

    // คืนค่า error ดิบๆ เพื่อให้ผู้ใช้เห็นว่าเกิดจากอะไรแน่
    const errorMessage = error.message;

    writeLog_('SYSTEM_AUTOMATION', 'BACKUP_DATA_ERROR', errorMessage);
    return buildResponse_(false, null, errorMessage);
  }
}

/**
 * หาหรือสร้างโฟลเดอร์สำหรับเก็บไฟล์สำรองข้อมูลทั้งหมด
 * @return {Folder} Google Drive Folder object
 */
function getOrCreateBackupFolder_() {
  const folderName = 'SIMS_Backups';
  const folders = DriveApp.getFoldersByName(folderName);

  if (folders.hasNext()) {
    return folders.next();
  }
  return DriveApp.createFolder(folderName);
}

/**
 * ลบไฟล์สำรองที่เก่าเกินจำนวนวันที่กำหนดทิ้ง (ย้ายไปถังขยะของ Google Drive)
 * @param {Folder} folder - โฟลเดอร์ที่เก็บไฟล์สำรอง
 * @param {number} maxAgeDays - อายุสูงสุดของไฟล์ที่จะเก็บไว้ (วัน)
 */
function cleanupOldBackups_(folder, maxAgeDays) {
  const files = folder.getFiles();
  const now = new Date();
  let deletedCount = 0;

  while (files.hasNext()) {
    const file = files.next();
    const ageInDays = (now - file.getDateCreated()) / (1000 * 60 * 60 * 24);

    if (ageInDays > maxAgeDays) {
      file.setTrashed(true);
      deletedCount++;
    }
  }

  if (deletedCount > 0) {
    Logger.log('ลบไฟล์สำรองเก่าที่หมดอายุแล้วจำนวน ' + deletedCount + ' ไฟล์');
  }
}

// ==================== MANUAL TRIGGER FUNCTIONS (เรียกจากหน้าเว็บได้ในอนาคตถ้าต้องการ) ====================

/**
 * ให้ Admin สั่งส่งรายงานยอดขายประจำวันทันทีด้วยมือ (ไม่ต้องรอ Trigger อัตโนมัติ)
 * @param {string} token - Session token (ต้องเป็น Admin)
 * @return {Object} buildResponse
 */
function manualSendDailyReport(token) {
  try {
    const session = requirePermission_(token, 'Automation', 'manage');
    sendDailySalesReportEmail_();

    writeRequiredAuditLog_(session.username, 'MANUAL_SEND_DAILY_REPORT', {
      triggeredBy: session.username,
      automation: 'DAILY_SALES_REPORT'
    });

    return buildResponse_(true, null, 'ส่งรายงานยอดขายประจำวันสำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

/**
 * ให้ Admin สั่งสำรองข้อมูลทันทีด้วยมือ (ไม่ต้องรอ Trigger อัตโนมัติ)
 * @param {string} token - Session token (ต้องเป็น Admin)
 * @return {Object} buildResponse
 */
function manualBackupData(token) {
  try {
    const session = requirePermission_(token, 'Automation', 'manage');
    const result = backupDataToGoogleDrive_();

    writeRequiredAuditLog_(session.username, 'MANUAL_BACKUP_DATA', {
      triggeredBy: session.username,
      automation: 'SPREADSHEET_BACKUP',
      backupResult: result.success ? 'success' : 'failed'
    });

    return result;
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== SETTINGS API (Phase F) ====================

/**
 * ตั้งค่าอีเมลผู้รับรายงาน Daily Sales Report
 * @param {string} token - Session token (ต้องมี Automation:manage)
 * @param {string} email - อีเมลที่ต้องการตั้งค่า
 */
function setAutomationReportEmail(token, email) {
  try {
    const session = requirePermission_(token, 'Automation', 'manage');
    const trimmedEmail = String(email || '').trim();

    if (!trimmedEmail) {
      return buildResponse_(false, null, 'กรุณากรอกอีเมล');
    }
    if (trimmedEmail === 'your-email@example.com') {
      return buildResponse_(false, null, 'กรุณาใช้อีเมลจริง ห้ามใช้ placeholder');
    }
    if (!isValidEmail_(trimmedEmail)) {
      return buildResponse_(false, null, 'รูปแบบอีเมลไม่ถูกต้อง');
    }

    setAutomationProperty_(AUTOMATION_PROPERTY_KEYS.REPORT_EMAIL, trimmedEmail);

    writeRequiredAuditLog_(session.username, 'SET_AUTOMATION_REPORT_EMAIL', {
      email: trimmedEmail
    });

    return buildResponse_(true, { email: trimmedEmail }, 'บันทึกอีเมลผู้รับรายงานสำเร็จ');
  } catch (error) {
    Logger.log('setAutomationReportEmail ผิดพลาด: ' + error.message);
    return buildResponse_(false, null, error.message);
  }
}

/**
 * ตั้งค่าจำนวนวันเก็บ Backup (Retention Days)
 * @param {string} token - Session token (ต้องมี Automation:manage)
 * @param {number} days - จำนวนวัน (1-365)
 */
function setAutomationRetentionDays(token, days) {
  try {
    const session = requirePermission_(token, 'Automation', 'manage');
    const numDays = Number(days);

    if (isNaN(numDays) || numDays < 1 || numDays > 365 || !Number.isInteger(numDays)) {
      return buildResponse_(false, null, 'จำนวนวันต้องเป็นตัวเลขจำนวนเต็มระหว่าง 1 ถึง 365');
    }

    setAutomationProperty_(AUTOMATION_PROPERTY_KEYS.BACKUP_RETENTION_DAYS, String(numDays));

    writeRequiredAuditLog_(session.username, 'SET_AUTOMATION_RETENTION_DAYS', {
      retentionDays: numDays
    });

    return buildResponse_(true, { retentionDays: numDays }, 'บันทึก Retention Days สำเร็จ (' + numDays + ' วัน)');
  } catch (error) {
    Logger.log('setAutomationRetentionDays ผิดพลาด: ' + error.message);
    return buildResponse_(false, null, error.message);
  }
}

/**
 * เปิด/ปิด Automation
 * @param {string} token - Session token (ต้องมี Automation:enable หรือ Automation:disable)
 * @param {string} automationId - 'DAILY_SALES_REPORT' หรือ 'SPREADSHEET_BACKUP'
 * @param {boolean} enabled - true = เปิด, false = ปิด
 */
function toggleAutomationEnabled(token, automationId, enabled) {
  try {
    const action = enabled ? 'enable' : 'disable';
    const session = requirePermission_(token, 'Automation', action);

    // Validate automationId
    const propertyKeyMap = {
      'DAILY_SALES_REPORT': AUTOMATION_PROPERTY_KEYS.DAILY_REPORT_ENABLED,
      'SPREADSHEET_BACKUP': AUTOMATION_PROPERTY_KEYS.BACKUP_ENABLED
    };

    const propertyKey = propertyKeyMap[automationId];
    if (!propertyKey) {
      return buildResponse_(false, null, 'Automation ID ไม่ถูกต้อง: ' + automationId);
    }

    setAutomationProperty_(propertyKey, String(enabled));

    const logAction = enabled ? 'ENABLE_AUTOMATION' : 'DISABLE_AUTOMATION';
    writeRequiredAuditLog_(session.username, logAction, {
      automationId: automationId,
      enabled: enabled
    });

    const label = automationId === 'DAILY_SALES_REPORT' ? 'Daily Sales Report' : 'Spreadsheet Backup';
    const actionLabel = enabled ? 'เปิด' : 'ปิด';
    return buildResponse_(true, { automationId: automationId, enabled: enabled }, actionLabel + ' ' + label + ' สำเร็จ');
  } catch (error) {
    Logger.log('toggleAutomationEnabled ผิดพลาด: ' + error.message);
    return buildResponse_(false, null, error.message);
  }
}

// ==================== TEST FUNCTIONS ====================

/**
 * ทดสอบ Log mapping และ status resolution (Phase B)
 * รันจาก Apps Script Editor — ไม่ต้องใช้ token
 */
function testAutomationStatusMapping_() {
  Logger.log('=== Automation Status Mapping Test ===');
  let passed = 0;
  let failed = 0;

  function assert(label, condition) {
    if (condition) {
      passed++;
      Logger.log('[PASS] ' + label);
    } else {
      failed++;
      Logger.log('[FAIL] ' + label);
    }
  }

  // 1) Action → Status mapping
  assert('SEND_DAILY_REPORT → Success', mapAutomationActionToStatus_('SEND_DAILY_REPORT') === 'Success');
  assert('SEND_DAILY_REPORT_ERROR → Error', mapAutomationActionToStatus_('SEND_DAILY_REPORT_ERROR') === 'Error');
  assert('SEND_DAILY_REPORT_SKIP → Skipped', mapAutomationActionToStatus_('SEND_DAILY_REPORT_SKIP') === 'Skipped');
  assert('SEND_DAILY_REPORT_DISABLED → Disabled', mapAutomationActionToStatus_('SEND_DAILY_REPORT_DISABLED') === 'Disabled');
  assert('BACKUP_DATA → Success', mapAutomationActionToStatus_('BACKUP_DATA') === 'Success');
  assert('BACKUP_DATA_ERROR → Error', mapAutomationActionToStatus_('BACKUP_DATA_ERROR') === 'Error');
  assert('BACKUP_DATA_DISABLED → Disabled', mapAutomationActionToStatus_('BACKUP_DATA_DISABLED') === 'Disabled');

  // 2) ไม่มี Log → null fields
  const emptyLogFields = resolveAutomationLogFields_(null);
  assert('No log → lastRun null', emptyLogFields.lastRun === null);
  assert('No log → lastStatus null', emptyLogFields.lastStatus === null);
  assert('No log → lastError null', emptyLogFields.lastError === null);

  // 3) Error log → lastError populated
  const errorLog = resolveAutomationLogFields_({
    Timestamp: '2026-08-11 08:00:00',
    Action: 'SEND_DAILY_REPORT_ERROR',
    Detail: 'Mail quota exceeded'
  });
  assert('Error log → lastStatus Error', errorLog.lastStatus === 'Error');
  assert('Error log → lastError set', errorLog.lastError === 'Mail quota exceeded');

  // 4) Success after Error → lastError cleared (ใช้ event ล่าสุดเท่านั้น)
  const mockLogs = [
    { Timestamp: '2026-08-11 07:00:00', User: 'SYSTEM_AUTOMATION', Action: 'SEND_DAILY_REPORT_ERROR', Detail: 'old error' },
    { Timestamp: '2026-08-11 08:00:00', User: 'SYSTEM_AUTOMATION', Action: 'SEND_DAILY_REPORT', Detail: 'ok' },
    { Timestamp: '2026-08-11 09:00:00', User: 'admin', Action: 'INSTALL_AUTOMATION_TRIGGERS', Detail: '{}' }
  ];
  const latestReport = getLatestAutomationLogEntry_('DAILY_SALES_REPORT', mockLogs);
  const latestFields = resolveAutomationLogFields_(latestReport);
  assert('Latest report log is Success', latestFields.lastStatus === 'Success');
  assert('Success clears lastError', latestFields.lastError === null);
  assert('Install log not used as last run', latestFields.lastRun === '2026-08-11 08:00:00');

  // 5) Backup latest log
  const backupLogs = [
    { Timestamp: '2026-08-10 23:00:00', User: 'SYSTEM_AUTOMATION', Action: 'BACKUP_DATA', Detail: 'SIMS_Backup_x' }
  ];
  const latestBackup = resolveAutomationLogFields_(getLatestAutomationLogEntry_('SPREADSHEET_BACKUP', backupLogs));
  assert('BACKUP_DATA → Success', latestBackup.lastStatus === 'Success');

  // 6) UI status: Not Installed / Enabled / Disabled
  assert('Not Installed', resolveAutomationUiStatus_(false, true) === 'Not Installed');
  assert('Enabled', resolveAutomationUiStatus_(true, true) === 'Enabled');
  assert('Disabled', resolveAutomationUiStatus_(true, false) === 'Disabled');

  // 7) Enabled flags default true
  assert('Daily report enabled default', isAutomationFeatureEnabled_(AUTOMATION_PROPERTY_KEYS.DAILY_REPORT_ENABLED));
  assert('Backup enabled default', isAutomationFeatureEnabled_(AUTOMATION_PROPERTY_KEYS.BACKUP_ENABLED));

  // 8) Full payload structure (live trigger + logs)
  const payload = buildAutomationStatusPayload_();
  assert('Payload has 2 automations', payload.automations && payload.automations.length === 2);
  assert('Payload has timezone', !!payload.timezone);
  payload.automations.forEach(function (item) {
    assert(item.id + ' has required fields',
      item.id && item.name && item.schedule && item.timezone !== undefined &&
      item.installed !== undefined && item.enabled !== undefined &&
      item.status && 'lastRun' in item && 'lastStatus' in item && 'lastError' in item
    );
  });

  Logger.log('=== Results: ' + passed + ' passed, ' + failed + ' failed ===');
  return { passed: passed, failed: failed };
}

/**
 * ทดสอบ Trigger Management (Phase A) จาก Apps Script Editor
 * ไม่ต้องใช้ session token — เรียก internal functions โดยตรง
 */
function testAutomationTriggerManagement_() {
  Logger.log('=== Automation Trigger Management Test ===');

  Logger.log('1) สถานะ Trigger ปัจจุบัน');
  const status = buildAutomationTriggerStatusPayload_();
  Logger.log(JSON.stringify(status, null, 2));

  Logger.log('2) ensureAutomationTrigger_ — Daily Report');
  const reportEnsure = ensureAutomationTrigger_('sendDailySalesReportEmail_', DAILY_REPORT_HOUR);
  Logger.log(JSON.stringify(reportEnsure));

  Logger.log('3) ensureAutomationTrigger_ — Backup (ควร skip ถ้ามีอยู่แล้ว)');
  const backupEnsure = ensureAutomationTrigger_('backupDataToGoogleDrive_', DAILY_BACKUP_HOUR);
  Logger.log(JSON.stringify(backupEnsure));

  Logger.log('4) ตรวจสอบว่า removeAutomationTriggers_ ไม่แตะ handler อื่น');
  const allHandlers = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  Logger.log('Handlers ทั้งหมดในโปรเจกต์: ' + JSON.stringify(allHandlers));

  Logger.log('5) Enable flags');
  Logger.log('Daily Report enabled: ' + isAutomationFeatureEnabled_(AUTOMATION_PROPERTY_KEYS.DAILY_REPORT_ENABLED));
  Logger.log('Backup enabled: ' + isAutomationFeatureEnabled_(AUTOMATION_PROPERTY_KEYS.BACKUP_ENABLED));

  Logger.log('=== Test Complete ===');
}

/**
 * ฟังก์ชันทดสอบ Trigger.gs ทั้งหมด (ทดสอบส่งอีเมลและสำรองข้อมูลทันที โดยไม่ต้องรอถึงเวลาที่ตั้งไว้)
 * รันจาก Apps Script Editor เพื่อตรวจสอบว่าฟังก์ชัน Automation ทำงานได้จริง
 * หมายเหตุ: ต้องแก้ไข REPORT_RECIPIENT_EMAIL ด้านบนเป็นอีเมลจริงก่อนทดสอบ ไม่งั้นจะส่งไม่สำเร็จ
 */
function testTrigger() {
  try {
    Logger.log('เริ่มทดสอบสำรองข้อมูล...');
    const backupResult = backupDataToGoogleDrive_();
    Logger.log('ผลการสำรองข้อมูล: ' + JSON.stringify(backupResult));

  } catch (error) {
    Logger.log('การทดสอบล้มเหลว: ' + error.message);
  }
}

/**
 * ฟังก์ชันชั่วคราวเพื่อให้ Admin รันผ่านหน้าจอ Apps Script Editor เพื่อขอสิทธิ์ (Authorize)
 * กรุณาเลือกรันฟังก์ชัน authorizeAutomation จากนั้นกดยอมรับสิทธิ์
 */
function authorizeAutomation() {
  const triggers = ScriptApp.getProjectTriggers();
  const quota = MailApp.getRemainingDailyQuota();
  const folder = DriveApp.getRootFolder();
  Logger.log('ทดสอบสิทธิ์เสร็จสิ้น! หากคุณเห็นข้อความนี้แปลว่าระบบพร้อมใช้งานแล้ว (มี Trigger ' + triggers.length + ' รายการ, โควต้าส่งอีเมลเหลือ ' + quota + ' ฉบับ)');
}

/**
 * วิเคราะห์ปัญหา Authorization ของ Automation (Step 5)
 * ส่งคืนข้อมูลเชิงลึกเกี่ยวกับสิทธิ์การใช้งาน
 */
function diagnoseAutomationAuthorization() {
  Logger.log('=== เริ่มตรวจสอบ Authorization ===');

  let effectiveUser = 'Unknown (Requires userinfo.email scope)';
  try {
    effectiveUser = Session.getEffectiveUser().getEmail();
  } catch (e) {
    Logger.log('Effective User: (Permission denied - ' + e.message + ')');
  }
  Logger.log('Effective User: ' + effectiveUser);

  const authInfo = ScriptApp.getAuthorizationInfo(ScriptApp.AuthMode.FULL);
  const status = authInfo.getAuthorizationStatus();
  Logger.log('Authorization Status: ' + status);

  if (status === ScriptApp.AuthorizationStatus.REQUIRED) {
    Logger.log('Authorization URL: ' + authInfo.getAuthorizationUrl());
  }

  let driveAuthorized = false;
  let driveError = null;
  try {
    DriveApp.getRootFolder();
    driveAuthorized = true;
    Logger.log('DriveApp: สามารถเข้าถึงได้');
  } catch (error) {
    driveError = error.message;
    Logger.log('DriveApp Error: ' + driveError);
  }

  const triggers = ScriptApp.getProjectTriggers();
  Logger.log('จำนวน Trigger ทั้งหมด: ' + triggers.length);
  triggers.forEach(t => Logger.log('- ' + t.getHandlerFunction()));

  return {
    effectiveUserEmail: effectiveUser,
    scriptTimeZone: Session.getScriptTimeZone(),
    authorizationStatus: status,
    authorizationUrl: status === ScriptApp.AuthorizationStatus.REQUIRED ? authInfo.getAuthorizationUrl() : null,
    driveAuthorized: driveAuthorized,
    driveError: driveError,
    triggerCount: triggers.length
  };
}

/**
 * ทดสอบการเชื่อมต่อ Google Drive โดยตรง (Step 6)
 * รันเพื่อจำลองการหา/สร้างโฟลเดอร์ โดยไม่ทำข้อมูลจริงพัง
 */
function testDriveAuthorization_() {
  Logger.log('=== ทดสอบการเข้าถึง Google Drive ===');
  try {
    const authInfo = ScriptApp.getAuthorizationInfo(ScriptApp.AuthMode.FULL);
    if (authInfo.getAuthorizationStatus() === ScriptApp.AuthorizationStatus.REQUIRED) {
      Logger.log('DRIVE_AUTHORIZATION_REQUIRED (ต้องการการกดยอมรับสิทธิ์)');
      return 'DRIVE_AUTHORIZATION_REQUIRED';
    }

    // ทดสอบเข้าถึง DriveApp
    DriveApp.getRootFolder();

    // ทดสอบหาโฟลเดอร์ SIMS_Backups (แค่หา ไม่สร้างถ้าไม่มี เพื่อหลีกเลี่ยงผลข้างเคียง)
    const folders = DriveApp.getFoldersByName('SIMS_Backups');
    const folderExists = folders.hasNext();
    Logger.log('SIMS_Backups folder exists: ' + folderExists);

    Logger.log('DRIVE_AUTHORIZED');
    return 'DRIVE_AUTHORIZED';
  } catch (error) {
    Logger.log('DRIVE_AUTHORIZATION_ERROR: ' + error.message);
    return 'DRIVE_AUTHORIZATION_ERROR';
  }
}
