/**
 * Dashboard.gs
 * ฟังก์ชันฝั่ง Server สำหรับคำนวณสถิติและข้อมูลสรุปที่แสดงในหน้า Dashboard
 * ประกอบด้วย:
 * - สถิติภาพรวม (ออเดอร์วันนี้, ยอดขายวันนี้/เดือนนี้, จำนวนสินค้า/ลูกค้า, สินค้าใกล้หมด)
 * - ข้อมูลกราฟยอดขายย้อนหลัง 7 วัน และ 12 เดือน
 */

// ==================== MAIN DASHBOARD DATA ====================

/**
 * ดึงข้อมูลสถิติสรุปทั้งหมดสำหรับแสดงในหน้า Dashboard
 * @param {string} token - Session token ของผู้ใช้ (ต้อง login แล้ว)
 * @return {Object} buildResponse - data ประกอบด้วยสถิติทั้งหมด
 */
function getDashboardStats(token) {
  try {
    const session = requirePermission_(token, 'Dashboard', 'view');

    const orders = filterDashboardOrders_(sheetToObjects_(SHEET_NAMES.ORDERS), session);
    const products = sheetToObjects_(SHEET_NAMES.PRODUCTS);
    const customers = sheetToObjects_(SHEET_NAMES.CUSTOMERS);

    // กรองเฉพาะออเดอร์ที่ไม่ถูกยกเลิก สำหรับคำนวณยอดขาย
    const validOrders = orders.filter(o => String(o.Status).trim() !== 'Cancelled');

    // ---- ออเดอร์วันนี้ ----
    const todayOrders = validOrders.filter(o => isToday_(o.OrderDate));
    const todayOrderCount = todayOrders.length;

    // ---- ยอดขายวันนี้ ----
    const todaySalesTotal = todayOrders.reduce((sum, o) => sum + (Number(o.TotalAmount) || 0), 0);

    // ---- ยอดขายเดือนนี้ ----
    const monthOrders = validOrders.filter(o => isThisMonth_(o.OrderDate));
    const monthSalesTotal = monthOrders.reduce((sum, o) => sum + (Number(o.TotalAmount) || 0), 0);

    // ---- จำนวนสินค้าทั้งหมด (นับเฉพาะที่ Active) ----
    const activeProducts = products.filter(p => String(p.Status).trim() === 'Active');
    const totalProductCount = activeProducts.length;

    // ---- จำนวนลูกค้าทั้งหมด ----
    const totalCustomerCount = customers.length;

    // ---- สินค้าใกล้หมด (Stock <= MinStock) ----
    const lowStockProducts = activeProducts
      .filter(p => Number(p.Stock) <= Number(p.MinStock))
      .map(p => ({
        productId: p.ProductID,
        productName: p.ProductName,
        stock: Number(p.Stock),
        minStock: Number(p.MinStock),
        unit: p.Unit
      }))
      .sort((a, b) => a.stock - b.stock);

    return buildResponse_(true, {
      todayOrderCount: todayOrderCount,
      todaySalesTotal: todaySalesTotal,
      monthSalesTotal: monthSalesTotal,
      totalProductCount: totalProductCount,
      totalCustomerCount: totalCustomerCount,
      lowStockCount: lowStockProducts.length,
      lowStockProducts: lowStockProducts.slice(0, 10) // แสดงแค่ 10 รายการแรกในตาราง
    }, 'ดึงข้อมูลสถิติสำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== CHART DATA: SALES LAST 7 DAYS ====================

/**
 * ดึงข้อมูลยอดขายย้อนหลัง 7 วัน สำหรับแสดงกราฟเส้น/กราฟแท่ง
 * @param {string} token - Session token ของผู้ใช้
 * @return {Object} buildResponse - data: Array ของ { date, label, total }
 */
function getSalesLast7Days(token) {
  try {
    const session = requirePermission_(token, 'Dashboard', 'view');

    const orders = filterDashboardOrders_(sheetToObjects_(SHEET_NAMES.ORDERS), session);
    const validOrders = orders.filter(o => String(o.Status).trim() !== 'Cancelled');

    const result = [];
    const timezone = Session.getScriptTimeZone();

    // สร้างข้อมูล 7 วันย้อนหลัง (รวมวันนี้)
    for (let i = 6; i >= 0; i--) {
      const targetDate = new Date();
      targetDate.setDate(targetDate.getDate() - i);
      const targetDateStr = Utilities.formatDate(targetDate, timezone, 'yyyy-MM-dd');

      const dayTotal = validOrders
        .filter(o => {
          const orderDateStr = Utilities.formatDate(new Date(o.OrderDate), timezone, 'yyyy-MM-dd');
          return orderDateStr === targetDateStr;
        })
        .reduce((sum, o) => sum + (Number(o.TotalAmount) || 0), 0);

      result.push({
        date: targetDateStr,
        label: Utilities.formatDate(targetDate, timezone, 'dd/MM'),
        total: dayTotal
      });
    }

    return buildResponse_(true, result, 'ดึงข้อมูลกราฟยอดขาย 7 วันสำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== CHART DATA: SALES LAST 12 MONTHS ====================

/**
 * ดึงข้อมูลยอดขายย้อนหลัง 12 เดือน สำหรับแสดงกราฟรายเดือน
 * @param {string} token - Session token ของผู้ใช้
 * @return {Object} buildResponse - data: Array ของ { yearMonth, label, total }
 */
function getSalesLast12Months(token) {
  try {
    const session = requirePermission_(token, 'Dashboard', 'view');

    const orders = filterDashboardOrders_(sheetToObjects_(SHEET_NAMES.ORDERS), session);
    const validOrders = orders.filter(o => String(o.Status).trim() !== 'Cancelled');
    const thaiMonthShort = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

    const result = [];
    const now = new Date();

    for (let i = 11; i >= 0; i--) {
      const targetDate = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const targetYear = targetDate.getFullYear();
      const targetMonth = targetDate.getMonth();

      const monthTotal = validOrders
        .filter(o => {
          const orderDate = new Date(o.OrderDate);
          return orderDate.getFullYear() === targetYear && orderDate.getMonth() === targetMonth;
        })
        .reduce((sum, o) => sum + (Number(o.TotalAmount) || 0), 0);

      result.push({
        yearMonth: targetYear + '-' + String(targetMonth + 1).padStart(2, '0'),
        label: thaiMonthShort[targetMonth] + ' ' + String(targetYear + 543).slice(-2),
        total: monthTotal
      });
    }

    return buildResponse_(true, result, 'ดึงข้อมูลกราฟยอดขาย 12 เดือนสำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== TOP SELLING PRODUCTS ====================

/**
 * ดึงรายการสินค้าขายดี 5 อันดับแรก (คำนวณจากยอดขายสะสมทั้งหมด)
 * @param {string} token - Session token ของผู้ใช้
 * @return {Object} buildResponse - data: Array ของ { productName, totalQty, totalAmount }
 */
function getTopSellingProducts(token) {
  try {
    const session = requirePermission_(token, 'Dashboard', 'view');

    const orderItems = sheetToObjects_(SHEET_NAMES.ORDER_ITEMS);
    const orders = filterDashboardOrders_(sheetToObjects_(SHEET_NAMES.ORDERS), session);
    
    // กรองหา OrderID ที่ถูกยกเลิก
    const cancelledOrderIds = new Set(
      orders.filter(o => String(o.Status).trim() === 'Cancelled').map(o => o.OrderID)
    );
    const allowedOrderIds = new Set(orders.map(o => String(o.OrderID)));

    const summary = {};

    orderItems.forEach(item => {
      if (!allowedOrderIds.has(String(item.OrderID))) return;
      if (cancelledOrderIds.has(item.OrderID)) return; // ข้ามออเดอร์ที่ถูกยกเลิก

      const key = item.ProductName;
      if (!summary[key]) {
        summary[key] = { productName: key, totalQty: 0, totalAmount: 0 };
      }
      summary[key].totalQty += Number(item.Quantity) || 0;
      summary[key].totalAmount += Number(item.Subtotal) || 0;
    });

    const sorted = Object.values(summary)
      .sort((a, b) => b.totalQty - a.totalQty)
      .slice(0, 5);

    return buildResponse_(true, sorted, 'ดึงข้อมูลสินค้าขายดีสำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== TEST FUNCTION ====================

/**
 * ฟังก์ชันทดสอบ Dashboard.gs ทั้งหมด
 * รันจาก Apps Script Editor เพื่อตรวจสอบว่าการคำนวณสถิติทำงานถูกต้อง
 */
function filterDashboardOrders_(orders, session) {
  if (String(session.role) === 'Sales') {
    return orders.filter(order => String(order.CreatedBy).trim() === String(session.username).trim());
  }
  // Stock dashboard intentionally does not expose sales figures.
  return String(session.role) === 'Stock' ? [] : orders;
}

function testDashboard_() {
  try {
    // Login ก่อนเพื่อให้ได้ token สำหรับทดสอบ
    const loginResult = loginUser('admin', 'admin123');
    if (!loginResult.success) {
      Logger.log('Login ล้มเหลว ไม่สามารถทดสอบต่อได้: ' + loginResult.message);
      return;
    }
    const token = loginResult.data.token;

    const stats = getDashboardStats(token);
    Logger.log('สถิติ Dashboard: ' + JSON.stringify(stats));

    const sales7Days = getSalesLast7Days(token);
    Logger.log('ยอดขาย 7 วัน: ' + JSON.stringify(sales7Days));

    const sales12Months = getSalesLast12Months(token);
    Logger.log('ยอดขาย 12 เดือน: ' + JSON.stringify(sales12Months));

    const topProducts = getTopSellingProducts(token);
    Logger.log('สินค้าขายดี: ' + JSON.stringify(topProducts));

  } catch (error) {
    Logger.log('การทดสอบล้มเหลว: ' + error.message);
  }
}
