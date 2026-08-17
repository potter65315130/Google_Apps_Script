/**
 * Utils.gs
 * ฟังก์ชันช่วยเหลือกลางที่ใช้ร่วมกันทุกโมดูลในระบบ
 * ประกอบด้วย: การเข้าถึง Spreadsheet, การสร้าง ID, การจัดรูปแบบวันที่,
 * การเขียน Log, และฟังก์ชัน Validation ทั่วไป
 */

// ==================== CONFIGURATION ====================

/**
 * ID ของ Google Spreadsheet ที่ใช้เป็นฐานข้อมูล
 * ให้แก้ไขค่านี้เป็น Spreadsheet ID ของคุณเอง
 */
const SPREADSHEET_ID = '15teQYGgEMqczCMXjdkPgCJ547XFuWG1jT7p14e6HoNY';

/**
 * ชื่อชีตทั้งหมดที่ใช้ในระบบ (เก็บเป็นค่าคงที่เพื่อป้องกันการพิมพ์ผิด)
 */
const SHEET_NAMES = {
  USERS: 'Users',
  PRODUCTS: 'Products',
  CUSTOMERS: 'Customers',
  ORDERS: 'Orders',
  ORDER_ITEMS: 'OrderItems',
  INVENTORY: 'Inventory',
  LOGS: 'Logs',
  PERMISSIONS: 'Permissions',
  CATEGORIES: 'Categories'
};

// ==================== SPREADSHEET ACCESS ====================

/**
 * ดึง Spreadsheet object หลักของระบบ
 * @return {Spreadsheet} Google Spreadsheet object
 */
function getSpreadsheet_() {
  try {
    return SpreadsheetApp.openById(SPREADSHEET_ID);
  } catch (error) {
    throw new Error('ไม่สามารถเปิด Spreadsheet ได้: ' + error.message);
  }
}

/**
 * ดึง Sheet object ตามชื่อที่ระบุ
 * @param {string} sheetName - ชื่อชีตที่ต้องการ (ใช้ค่าจาก SHEET_NAMES)
 * @return {Sheet} Google Sheet object
 */
function getSheet_(sheetName) {
  try {
    const ss = getSpreadsheet_();
    const sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      throw new Error('ไม่พบชีตชื่อ: ' + sheetName);
    }
    return sheet;
  } catch (error) {
    throw new Error('getSheet ผิดพลาด: ' + error.message);
  }
}

/**
 * แปลงข้อมูลทั้งหมดในชีตให้เป็น Array ของ Object โดยใช้แถวแรกเป็นชื่อ key
 * @param {string} sheetName - ชื่อชีตที่ต้องการอ่านข้อมูล
 * @return {Array<Object>} Array ของข้อมูลแต่ละแถวในรูปแบบ Object
 */
function sheetToObjects_(sheetName) {
  try {
    const sheet = getSheet_(sheetName);
    const data = sheet.getDataRange().getValues();
    if (data.length < 2) return []; // ไม่มีข้อมูล มีแค่หัวตาราง

    const headers = data[0];
    const rows = data.slice(1);

    return rows
      .filter(row => row.some(cell => cell !== '' && cell !== null)) // ตัดแถวว่างทิ้ง
      .map(row => {
        const obj = {};
        headers.forEach((header, index) => {
          let cellValue = row[index];
          if (cellValue instanceof Date) {
            cellValue = Utilities.formatDate(cellValue, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
          }
          obj[header] = cellValue;
        });
        return obj;
      });
  } catch (error) {
    throw new Error('sheetToObjects ผิดพลาด: ' + error.message);
  }
}

/**
 * หาแถวในชีตด้วยค่าคอลัมน์ ID ที่ระบุ (คืนค่า row index จริงในชีต เริ่มที่ 1)
 * @param {string} sheetName - ชื่อชีต
 * @param {string} idColumnName - ชื่อคอลัมน์ที่เก็บ ID (เช่น 'ProductID')
 * @param {string} idValue - ค่า ID ที่ต้องการค้นหา
 * @return {number} row index (1-based) หรือ -1 ถ้าไม่พบ
 */
function findRowIndexById_(sheetName, idColumnName, idValue) {
  try {
    const sheet = getSheet_(sheetName);
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    const idColIndex = headers.indexOf(idColumnName);

    if (idColIndex === -1) {
      throw new Error('ไม่พบคอลัมน์ชื่อ: ' + idColumnName);
    }

    for (let i = 1; i < data.length; i++) {
      if (String(data[i][idColIndex]) === String(idValue)) {
        return i + 1; // แปลงเป็น 1-based row number ของ Sheet
      }
    }
    return -1;
  } catch (error) {
    throw new Error('findRowIndexById ผิดพลาด: ' + error.message);
  }
}

// ==================== ID GENERATION ====================

/**
 * สร้าง ID ใหม่แบบอัตโนมัติ (นำหน้าด้วย prefix + running number 3 หลัก)
 * @param {string} sheetName - ชื่อชีตที่ต้องการสร้าง ID
 * @param {string} idColumnName - ชื่อคอลัมน์ ID ในชีตนั้น
 * @param {string} prefix - ตัวอักษรนำหน้า เช่น 'P' สำหรับ Product
 * @return {string} ID ใหม่ เช่น 'P001'
 */
function generateNextId_(sheetName, idColumnName, prefix) {
  try {
    const records = sheetToObjects_(sheetName);
    if (records.length === 0) return prefix + '001';

    const numbers = records
      .map(r => {
        const idStr = String(r[idColumnName] || '');
        const numPart = idStr.replace(prefix, '');
        return parseInt(numPart, 10) || 0;
      })
      .filter(n => !isNaN(n));

    const maxNum = numbers.length > 0 ? Math.max(...numbers) : 0;
    const nextNum = maxNum + 1;
    return prefix + String(nextNum).padStart(3, '0');
  } catch (error) {
    throw new Error('generateNextId ผิดพลาด: ' + error.message);
  }
}

// ==================== DATE / TIME HELPERS ====================

/**
 * คืนค่าวันที่-เวลาปัจจุบันในรูปแบบมาตรฐาน (สำหรับบันทึกลง Sheet)
 * @return {string} วันที่รูปแบบ 'yyyy-MM-dd HH:mm:ss'
 */
function getCurrentTimestamp_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
}

/**
 * คืนค่าวันที่ปัจจุบันแบบไม่มีเวลา
 * @return {string} วันที่รูปแบบ 'yyyy-MM-dd'
 */
function getCurrentDateOnly_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

/**
 * ตรวจสอบว่าวันที่ที่ระบุอยู่ในวันนี้หรือไม่
 * @param {Date|string} dateValue - ค่าวันที่ที่ต้องการตรวจสอบ
 * @return {boolean} true ถ้าเป็นวันนี้
 */
function isToday_(dateValue) {
  try {
    const date = new Date(dateValue);
    const dateStr = Utilities.formatDate(date, Session.getScriptTimeZone(), 'yyyy-MM-dd');
    return dateStr === getCurrentDateOnly_();
  } catch (error) {
    return false;
  }
}

/**
 * ตรวจสอบว่าวันที่ที่ระบุอยู่ในเดือนปัจจุบันหรือไม่
 * @param {Date|string} dateValue - ค่าวันที่ที่ต้องการตรวจสอบ
 * @return {boolean} true ถ้าอยู่ในเดือนนี้
 */
function isThisMonth_(dateValue) {
  try {
    const date = new Date(dateValue);
    const now = new Date();
    return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
  } catch (error) {
    return false;
  }
}

/**
 * จัดรูปแบบวันที่ให้อ่านง่ายแบบไทย (ใช้ได้ทั้งฝั่ง Server)
 * @param {string|Date} dateValue - ค่าวันที่ที่ต้องการจัดรูปแบบ
 * @return {string} วันที่รูปแบบ 'dd/MM/yyyy'
 */
function formatDateThai_(dateValue) {
  try {
    if (!dateValue) return '-';
    const date = new Date(dateValue);
    if (isNaN(date.getTime())) return '-';
    const day = String(date.getDate()).padStart(2, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const year = date.getFullYear();
    return day + '/' + month + '/' + year;
  } catch (error) {
    return '-';
  }
}

// ==================== LOGGING ====================

/**
 * บันทึก Log การทำงานของระบบลงในชีต Logs
 * @param {string} user - ชื่อผู้ใช้ที่ทำรายการ
 * @param {string} action - ประเภทการกระทำ เช่น 'CREATE_ORDER'
 * @param {string} detail - รายละเอียดเพิ่มเติม
 */
function writeLog_(user, action, detail) {
  try {
    const sheet = getSheet_(SHEET_NAMES.LOGS);
    const logId = 'L' + new Date().getTime();
    sheet.appendRow([logId, getCurrentTimestamp_(), user, action, detail]);
  } catch (error) {
    // การเขียน Log ล้มเหลวไม่ควรทำให้ระบบหลักหยุดทำงาน จึงแค่บันทึกใน Logger
    Logger.log('writeLog ผิดพลาด: ' + error.message);
  }
}

/**
 * Audit log for security-sensitive operations. Unlike writeLog_(), failure is
 * propagated to the caller so the failure cannot be silently ignored.
 */
function writeRequiredAuditLog_(user, action, details) {
  const sheet = getSheet_(SHEET_NAMES.LOGS);
  const logId = 'L' + new Date().getTime() + Math.floor(Math.random() * 1000);
  const detail = typeof details === 'string' ? details : JSON.stringify(details || {});
  sheet.appendRow([logId, getCurrentTimestamp_(), user, action, detail]);
}

// ==================== VALIDATION HELPERS ====================

/**
 * ตรวจสอบว่าค่าที่ส่งเข้ามาไม่ว่างเปล่า
 * @param {*} value - ค่าที่ต้องการตรวจสอบ
 * @param {string} fieldName - ชื่อฟิลด์ (ใช้แสดงใน error message)
 * @throws {Error} ถ้าค่าว่างเปล่า
 */
function validateRequired_(value, fieldName) {
  if (value === null || value === undefined || String(value).trim() === '') {
    throw new Error(`กรุณากรอก ${fieldName}`);
  }
}

/**
 * ตรวจสอบว่าค่าเป็นตัวเลขและมากกว่าหรือเท่ากับ 0
 * @param {*} value - ค่าที่ต้องการตรวจสอบ
 * @param {string} fieldName - ชื่อฟิลด์ (ใช้แสดงใน error message)
 * @throws {Error} ถ้าไม่ใช่ตัวเลขหรือติดลบ
 */
function validateNonNegativeNumber_(value, fieldName) {
  const num = Number(value);
  if (isNaN(num) || num < 0) {
    throw new Error(`${fieldName} ต้องเป็นตัวเลขที่มากกว่าหรือเท่ากับ 0`);
  }
}

/**
 * ตรวจสอบว่าค่าเป็นตัวเลขและมากกว่า 0 (ไม่อนุญาตค่า 0)
 * @param {*} value - ค่าที่ต้องการตรวจสอบ
 * @param {string} fieldName - ชื่อฟิลด์ (ใช้แสดงใน error message)
 * @throws {Error} ถ้าไม่ใช่ตัวเลขหรือน้อยกว่าหรือเท่ากับ 0
 */
function validatePositiveNumber_(value, fieldName) {
  const num = Number(value);
  if (isNaN(num) || num <= 0) {
    throw new Error(`${fieldName} ต้องเป็นตัวเลขที่มากกว่า 0`);
  }
}

/**
 * ตรวจสอบรูปแบบอีเมลเบื้องต้น
 * @param {string} email - อีเมลที่ต้องการตรวจสอบ
 * @return {boolean} true ถ้ารูปแบบถูกต้อง (หรือเป็นค่าว่าง เพราะอีเมลไม่บังคับ)
 */
function isValidEmail_(email) {
  if (!email) return true;
  const regex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return regex.test(email);
}

/**
 * สร้าง Response object มาตรฐานสำหรับส่งกลับไปยัง Client (ทั้งฝั่ง UI และ API)
 * @param {boolean} success - สถานะความสำเร็จ
 * @param {*} data - ข้อมูลที่ต้องการส่งกลับ (กรณีสำเร็จ)
 * @param {string} message - ข้อความแจ้งผล
 * @return {Object} { success, data, message }
 */
function buildResponse_(success, data, message) {
  return {
    success: success,
    data: data || null,
    message: message || ''
  };
}

// ==================== TEST FUNCTION ====================

/**
 * ฟังก์ชันทดสอบว่า Utils.gs เชื่อมต่อกับ Spreadsheet ได้ถูกต้อง
 * รันฟังก์ชันนี้จาก Apps Script Editor เพื่อตรวจสอบการตั้งค่าเบื้องต้น
 */
function testUtils_() {
  try {
    const ss = getSpreadsheet_();
    Logger.log('เชื่อมต่อ Spreadsheet สำเร็จ: ' + ss.getName());
    Logger.log('เวลาปัจจุบัน: ' + getCurrentTimestamp_());
    Logger.log('ทดสอบ generateNextId: ' + generateNextId_(SHEET_NAMES.PRODUCTS, 'ProductID', 'P'));
  } catch (error) {
    Logger.log('การทดสอบล้มเหลว: ' + error.message);
  }
}
