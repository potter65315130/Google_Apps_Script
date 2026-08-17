/**
 * Report.gs
 * ฟังก์ชันสร้างรายงานยอดขาย และ Export ข้อมูลเป็น CSV/PDF
 * ประกอบด้วย:
 * - getDailySalesReport: รายงานยอดขายรายวัน (ภายในช่วงวันที่ที่กำหนด)
 * - getMonthlySalesReport: รายงานยอดขายรายเดือน (ภายในปีที่กำหนด)
 * - exportSalesReportCsv: สร้างไฟล์ CSV ของรายงาน เก็บใน Google Drive แล้วคืน URL ดาวน์โหลด
 * - exportSalesReportPdf: สร้างไฟล์ PDF ของรายงาน เก็บใน Google Drive แล้วคืน URL ดาวน์โหลด
 */

// ==================== DAILY SALES REPORT ====================

/**
 * สร้างรายงานยอดขายรายวัน ภายในช่วงวันที่ที่กำหนด
 * @param {string} token - Session token
 * @param {string} startDate - วันที่เริ่มต้น รูปแบบ 'yyyy-MM-dd'
 * @param {string} endDate - วันที่สิ้นสุด รูปแบบ 'yyyy-MM-dd'
 * @return {Object} buildResponse - data: Array ของ { date, orderCount, totalSales }
 */
function getDailySalesReport(token, startDate, endDate) {
  try {
    const session = requirePermission_(token, 'Reports', 'view');
    assertSalesReportScope_(session);
    validateRequired_(startDate, 'วันที่เริ่มต้น');
    validateRequired_(endDate, 'วันที่สิ้นสุด');

    const start = new Date(startDate);
    start.setHours(0, 0, 0, 0);
    const end = new Date(endDate);
    end.setHours(23, 59, 59, 999);

    if (start > end) {
      throw new Error('วันที่เริ่มต้นต้องมาก่อนวันที่สิ้นสุด');
    }

    const orders = filterReportOrders_(sheetToObjects_(SHEET_NAMES.ORDERS), session)
      .filter(o => String(o.Status).trim() !== 'Cancelled')
      .filter(o => {
        const orderDate = new Date(o.OrderDate);
        return orderDate >= start && orderDate <= end;
      });

    const timezone = Session.getScriptTimeZone();
    const dailyMap = {};

    orders.forEach(o => {
      const dateKey = Utilities.formatDate(new Date(o.OrderDate), timezone, 'yyyy-MM-dd');
      if (!dailyMap[dateKey]) {
        dailyMap[dateKey] = { date: dateKey, orderCount: 0, totalSales: 0 };
      }
      dailyMap[dateKey].orderCount += 1;
      dailyMap[dateKey].totalSales += Number(o.TotalAmount) || 0;
    });

    const result = Object.values(dailyMap).sort((a, b) => new Date(a.date) - new Date(b.date));

    return buildResponse_(true, result, 'สร้างรายงานยอดขายรายวันสำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== MONTHLY SALES REPORT ====================

/**
 * สร้างรายงานยอดขายรายเดือน ภายในปีที่กำหนด (12 เดือน)
 * @param {string} token - Session token
 * @param {number} year - ปี ค.ศ. ที่ต้องการดูรายงาน เช่น 2026
 * @return {Object} buildResponse - data: Array ของ { month, monthLabel, orderCount, totalSales }
 */
function getMonthlySalesReport(token, year) {
  try {
    const session = requirePermission_(token, 'Reports', 'view');
    assertSalesReportScope_(session);
    validateRequired_(year, 'ปี');

    const targetYear = Number(year);
    const thaiMonthFull = [
      'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
      'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'
    ];

    const orders = filterReportOrders_(sheetToObjects_(SHEET_NAMES.ORDERS), session)
      .filter(o => String(o.Status).trim() !== 'Cancelled')
      .filter(o => new Date(o.OrderDate).getFullYear() === targetYear);

    const result = [];
    for (let month = 0; month < 12; month++) {
      const monthOrders = orders.filter(o => new Date(o.OrderDate).getMonth() === month);
      const totalSales = monthOrders.reduce((sum, o) => sum + (Number(o.TotalAmount) || 0), 0);

      result.push({
        month: month + 1,
        monthLabel: thaiMonthFull[month] + ' ' + (targetYear + 543),
        orderCount: monthOrders.length,
        totalSales: totalSales
      });
    }

    return buildResponse_(true, result, 'สร้างรายงานยอดขายรายเดือนสำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== DETAILED SALES REPORT (สำหรับ Export) ====================

/**
 * ดึงรายการออเดอร์แบบละเอียด (รวมรายการสินค้าในแต่ละออเดอร์) ภายในช่วงวันที่ที่กำหนด
 * ใช้เป็นฐานข้อมูลสำหรับสร้างไฟล์ Export CSV/PDF
 * @param {string} token - Session token
 * @param {string} startDate - วันที่เริ่มต้น รูปแบบ 'yyyy-MM-dd'
 * @param {string} endDate - วันที่สิ้นสุด รูปแบบ 'yyyy-MM-dd'
 * @return {Array<Object>} รายการแถวข้อมูลแบบละเอียด (ใช้ภายในไฟล์นี้เท่านั้น ไม่ expose ตรงให้ Client)
 */
function assertSalesReportScope_(session) {
  if (String(session.role) === 'Stock') throw new Error('Role Stock ดูได้เฉพาะรายงาน Inventory');
}

function filterReportOrders_(orders, session) {
  return String(session.role) === 'Sales'
    ? orders.filter(order => String(order.CreatedBy).trim() === String(session.username).trim())
    : orders;
}

function getInventoryReport(token) {
  try {
    const session = requirePermission_(token, 'Reports', 'view');
    if (!['Admin', 'Manager', 'Stock', 'Viewer'].includes(String(session.role))) throw new Error('ไม่มีสิทธิ์ดูรายงาน Inventory');
    const products = sheetToObjects_(SHEET_NAMES.PRODUCTS).map(product => ({
      productId: product.ProductID, productName: product.ProductName, stock: Number(product.Stock) || 0,
      minStock: Number(product.MinStock) || 0, unit: product.Unit,
      lowStock: Number(product.Stock) <= Number(product.MinStock)
    }));
    return buildResponse_(true, products, 'ดึงรายงาน Inventory สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

function _getDetailedSalesRows(token, startDate, endDate, session) {
  // ไม่ต้อง requireLogin/requirePermission ที่นี่ เพราะฟังก์ชัน Export ที่เรียกใช้ จะตรวจสิทธิ์ล่วงหน้าแล้ว
  // requireLogin_(token);

  const start = new Date(startDate);
  start.setHours(0, 0, 0, 0);
  const end = new Date(endDate);
  end.setHours(23, 59, 59, 999);

  const orders = filterReportOrders_(sheetToObjects_(SHEET_NAMES.ORDERS), session)
    .filter(o => String(o.Status).trim() !== 'Cancelled')
    .filter(o => {
      const orderDate = new Date(o.OrderDate);
      return orderDate >= start && orderDate <= end;
    });

  const allItems = sheetToObjects_(SHEET_NAMES.ORDER_ITEMS);
  const rows = [];

  orders.forEach(order => {
    const items = allItems.filter(item => String(item.OrderID) === String(order.OrderID));
    items.forEach(item => {
      rows.push({
        orderId: order.OrderID,
        orderDate: formatDateThai_(order.OrderDate),
        customerName: order.CustomerName,
        productName: item.ProductName,
        quantity: Number(item.Quantity),
        price: Number(item.Price),
        subtotal: Number(item.Subtotal)
      });
    });
  });

  return rows;
}

// ==================== EXPORT CSV ====================

/**
 * สร้างไฟล์ CSV รายงานยอดขายแบบละเอียด บันทึกลง Google Drive และคืน URL ดาวน์โหลด
 * @param {string} token - Session token
 * @param {string} startDate - วันที่เริ่มต้น รูปแบบ 'yyyy-MM-dd'
 * @param {string} endDate - วันที่สิ้นสุด รูปแบบ 'yyyy-MM-dd'
 * @return {Object} buildResponse - data: { fileUrl, fileName }
 */
function exportSalesReportCsv(token, startDate, endDate) {
  try {
    const session = requirePermission_(token, 'Reports', 'export');
    assertSalesReportScope_(session);
    validateRequired_(startDate, 'วันที่เริ่มต้น');
    validateRequired_(endDate, 'วันที่สิ้นสุด');

    const rows = _getDetailedSalesRows(token, startDate, endDate, session);

    // ---- สร้างเนื้อหา CSV ----
    const headers = ['รหัสออเดอร์', 'วันที่', 'ลูกค้า', 'สินค้า', 'จำนวน', 'ราคาต่อหน่วย', 'ยอดรวม'];
    const csvLines = [headers.join(',')];

    rows.forEach(row => {
      const line = [
        csvEscape_(row.orderId),
        csvEscape_(row.orderDate),
        csvEscape_(row.customerName),
        csvEscape_(row.productName),
        row.quantity,
        row.price,
        row.subtotal
      ].join(',');
      csvLines.push(line);
    });

    // เพิ่มบรรทัดสรุปยอดรวมทั้งหมดด้านล่างสุด
    const grandTotal = rows.reduce((sum, r) => sum + r.subtotal, 0);
    csvLines.push('');
    csvLines.push(',,,,,รวมทั้งหมด,' + grandTotal);

    const csvContent = '\uFEFF' + csvLines.join('\n'); // ใส่ BOM เพื่อให้ Excel เปิดภาษาไทยได้ถูกต้อง

    const fileName = 'รายงานยอดขาย_' + startDate + '_ถึง_' + endDate + '.csv';
    const folder = getOrCreateReportFolder_();
    const file = folder.createFile(fileName, csvContent, MimeType.CSV);

    writeLog_(session ? session.username : 'unknown', 'EXPORT_CSV', 'Export รายงาน CSV: ' + fileName);

    return buildResponse_(true, {
      fileUrl: file.getUrl(),
      fileName: fileName
    }, 'สร้างไฟล์ CSV สำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

/**
 * Escape ค่าสำหรับ CSV (ครอบด้วย quote ถ้ามี comma หรือ quote อยู่ในข้อความ)
 * @param {string} value - ค่าที่ต้องการ escape
 * @return {string} ค่าที่ escape แล้ว
 */
function csvEscape_(value) {
  const str = String(value === null || value === undefined ? '' : value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

// ==================== EXPORT PDF ====================

/**
 * สร้างไฟล์ PDF รายงานยอดขายแบบละเอียด บันทึกลง Google Drive และคืน URL ดาวน์โหลด
 * ใช้วิธีสร้าง Google Sheet ชั่วคราว ใส่ข้อมูล จัดรูปแบบ แล้ว Export เป็น PDF ผ่าน URL Export ของ Sheets
 * @param {string} token - Session token
 * @param {string} startDate - วันที่เริ่มต้น รูปแบบ 'yyyy-MM-dd'
 * @param {string} endDate - วันที่สิ้นสุด รูปแบบ 'yyyy-MM-dd'
 * @return {Object} buildResponse - data: { fileUrl, fileName }
 */
function exportSalesReportPdf(token, startDate, endDate) {
  let tempSpreadsheet = null;

  try {
    const session = requirePermission_(token, 'Reports', 'export');
    assertSalesReportScope_(session);
    validateRequired_(startDate, 'วันที่เริ่มต้น');
    validateRequired_(endDate, 'วันที่สิ้นสุด');

    const rows = _getDetailedSalesRows(token, startDate, endDate, session);

    // ---- สร้าง Spreadsheet ชั่วคราวสำหรับจัดรูปแบบก่อน Export เป็น PDF ----
    tempSpreadsheet = SpreadsheetApp.create('TEMP_รายงานยอดขาย_' + new Date().getTime());
    const sheet = tempSpreadsheet.getSheets()[0];

    sheet.getRange(1, 1, 1, 4).merge().setValue('รายงานยอดขาย').setFontSize(16).setFontWeight('bold').setHorizontalAlignment('center');
    sheet.getRange(2, 1, 1, 4).merge().setValue('ช่วงวันที่: ' + startDate + ' ถึง ' + endDate).setHorizontalAlignment('center');

    const headers = ['รหัสออเดอร์', 'วันที่', 'ลูกค้า', 'สินค้า', 'จำนวน', 'ราคาต่อหน่วย', 'ยอดรวม'];
    sheet.getRange(4, 1, 1, headers.length).setValues([headers]).setFontWeight('bold').setBackground('#2563eb').setFontColor('#ffffff');

    if (rows.length > 0) {
      const dataRows = rows.map(r => [r.orderId, r.orderDate, r.customerName, r.productName, r.quantity, r.price, r.subtotal]);
      sheet.getRange(5, 1, dataRows.length, headers.length).setValues(dataRows);

      const grandTotal = rows.reduce((sum, r) => sum + r.subtotal, 0);
      const totalRow = 5 + dataRows.length;
      sheet.getRange(totalRow, 6).setValue('รวมทั้งหมด').setFontWeight('bold');
      sheet.getRange(totalRow, 7).setValue(grandTotal).setFontWeight('bold');
    }

    sheet.autoResizeColumns(1, headers.length);
    SpreadsheetApp.flush();

    // ---- Export เป็น PDF ผ่าน URL Export ของ Google Sheets ----
    const exportUrl = 'https://docs.google.com/spreadsheets/d/' + tempSpreadsheet.getId() +
      '/export?format=pdf&size=A4&portrait=true&fitw=true&gridlines=false&printtitle=false';

    const token_oauth = ScriptApp.getOAuthToken();
    const response = UrlFetchApp.fetch(exportUrl, {
      headers: { Authorization: 'Bearer ' + token_oauth }
    });

    const fileName = 'รายงานยอดขาย_' + startDate + '_ถึง_' + endDate + '.pdf';
    const folder = getOrCreateReportFolder_();
    const pdfFile = folder.createFile(response.getBlob().setName(fileName));

    // ลบ Spreadsheet ชั่วคราวทิ้ง (ไม่ต้องเก็บไว้ เพราะแปลงเป็น PDF แล้ว)
    DriveApp.getFileById(tempSpreadsheet.getId()).setTrashed(true);

    writeLog_(session ? session.username : 'unknown', 'EXPORT_PDF', 'Export รายงาน PDF: ' + fileName);

    return buildResponse_(true, {
      fileUrl: pdfFile.getUrl(),
      fileName: fileName
    }, 'สร้างไฟล์ PDF สำเร็จ');

  } catch (error) {
    // ล้าง Spreadsheet ชั่วคราวถ้ายังค้างอยู่ (กรณี error ระหว่างทาง)
    if (tempSpreadsheet) {
      try {
        DriveApp.getFileById(tempSpreadsheet.getId()).setTrashed(true);
      } catch (cleanupError) {
        Logger.log('ล้าง Spreadsheet ชั่วคราวล้มเหลว: ' + cleanupError.message);
      }
    }
    return buildResponse_(false, null, error.message);
  }
}

// ==================== FOLDER HELPER ====================

/**
 * หาหรือสร้างโฟลเดอร์ใน Google Drive สำหรับเก็บไฟล์รายงาน Export ทั้งหมด
 * @return {Folder} Google Drive Folder object
 */
function getOrCreateReportFolder_() {
  const folderName = 'SIMS_Reports_Export';
  const folders = DriveApp.getFoldersByName(folderName);

  if (folders.hasNext()) {
    return folders.next();
  }
  return DriveApp.createFolder(folderName);
}

// ==================== TEST FUNCTION ====================

/**
 * ฟังก์ชันทดสอบ Report.gs ทั้งหมด (รายงานรายวัน, รายเดือน, Export CSV)
 * รันจาก Apps Script Editor เพื่อตรวจสอบว่าระบบรายงานทำงานถูกต้อง
 * หมายเหตุ: การทดสอบ Export PDF ใช้เวลานานกว่า จึงแยกทดสอบเฉพาะ CSV ในฟังก์ชันนี้
 */
function testReport_() {
  try {
    const loginResult = loginUser('admin', 'admin123');
    if (!loginResult.success) {
      Logger.log('Login ล้มเหลว: ' + loginResult.message);
      return;
    }
    const token = loginResult.data.token;

    const todayStr = getCurrentDateOnly_();
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const startDateStr = Utilities.formatDate(thirtyDaysAgo, Session.getScriptTimeZone(), 'yyyy-MM-dd');

    // ทดสอบรายงานรายวัน
    const dailyReport = getDailySalesReport(token, startDateStr, todayStr);
    Logger.log('รายงานยอดขายรายวัน: ' + JSON.stringify(dailyReport));

    // ทดสอบรายงานรายเดือน
    const currentYear = new Date().getFullYear();
    const monthlyReport = getMonthlySalesReport(token, currentYear);
    Logger.log('รายงานยอดขายรายเดือน: ' + JSON.stringify(monthlyReport));

    // ทดสอบ Export CSV
    const csvResult = exportSalesReportCsv(token, startDateStr, todayStr);
    Logger.log('ผลการ Export CSV: ' + JSON.stringify(csvResult));

  } catch (error) {
    Logger.log('การทดสอบล้มเหลว: ' + error.message);
  }
}
