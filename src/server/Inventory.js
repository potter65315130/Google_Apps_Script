/**
 * Inventory.gs
 * ระบบจัดการสต็อกสินค้า (Inventory Management)
 * ประกอบด้วย:
 * - stockIn: รับสินค้าเข้าคลัง (เพิ่มสต็อก)
 * - stockOut: เบิกสินค้าออกจากคลัง (ลดสต็อก - ไม่ผ่านการขาย เช่น ของเสีย/สูญหาย)
 * - recordInventoryMovement: บันทึกประวัติการเคลื่อนไหวสต็อก (ใช้ร่วมกับ Order.gs)
 * - getInventoryHistory: ดึงประวัติการเคลื่อนไหวสต็อกทั้งหมด
 */

// ==================== STOCK IN (รับสินค้าเข้า) ====================

/**
 * รับสินค้าเข้าคลัง (เพิ่มสต็อก) พร้อมบันทึกประวัติการเคลื่อนไหว
 * ใช้เมื่อสั่งซื้อสินค้าจากซัพพลายเออร์ หรือปรับปรุงสต็อกเพิ่ม
 * @param {string} token - Session token
 * @param {string} productId - รหัสสินค้าที่ต้องการรับเข้า
 * @param {number} quantity - จำนวนที่รับเข้า (ต้องมากกว่า 0)
 * @param {string} reason - เหตุผล/หมายเหตุ เช่น 'รับสินค้าจากซัพพลายเออร์ A'
 * @return {Object} buildResponse - data: { newStock }
 */
function stockIn(token, productId, quantity, reason) {
  try {
    const session = requirePermission_(token, 'Inventory', 'stockIn');

    validateRequired_(productId, 'รหัสสินค้า');
    validatePositiveNumber_(quantity, 'จำนวนที่รับเข้า');

    if (Number(quantity) <= 0) {
      throw new Error('จำนวนที่รับเข้าต้องมากกว่า 0');
    }

    const products = sheetToObjects_(SHEET_NAMES.PRODUCTS);
    const product = products.find(p => String(p.ProductID) === String(productId));
    if (!product) {
      throw new Error('ไม่พบสินค้ารหัสนี้ในระบบ');
    }

    const newStock = adjustProductStock_(productId, Number(quantity));

    recordInventoryMovement_( 
      productId,
      product.ProductName,
      'IN',
      Number(quantity),
      reason && reason.trim() ? reason.trim() : 'รับสินค้าเข้าคลัง',
      session.username
    );

    writeLog_(session.username, 'STOCK_IN', 'รับสินค้าเข้า: ' + product.ProductName + ' จำนวน ' + quantity);
    return buildResponse_(true, { newStock: newStock }, 'รับสินค้าเข้าคลังสำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== STOCK OUT (เบิกสินค้าออก) ====================

/**
 * เบิกสินค้าออกจากคลัง (ลดสต็อก) โดยไม่ผ่านการขาย
 * ใช้เมื่อสินค้าเสียหาย, หมดอายุ, สูญหาย, หรือนำไปใช้ภายในองค์กร
 * @param {string} token - Session token
 * @param {string} productId - รหัสสินค้าที่ต้องการเบิกออก
 * @param {number} quantity - จำนวนที่เบิกออก (ต้องมากกว่า 0)
 * @param {string} reason - เหตุผล เช่น 'สินค้าหมดอายุ', 'สินค้าเสียหาย'
 * @return {Object} buildResponse - data: { newStock }
 */
function stockOut(token, productId, quantity, reason) {
  try {
    const session = requirePermission_(token, 'Inventory', 'stockOut');

    validateRequired_(productId, 'รหัสสินค้า');
    validatePositiveNumber_(quantity, 'จำนวนที่เบิกออก');
    validateRequired_(reason, 'เหตุผลการเบิกออก');

    if (Number(quantity) <= 0) {
      throw new Error('จำนวนที่เบิกออกต้องมากกว่า 0');
    }

    const products = sheetToObjects_(SHEET_NAMES.PRODUCTS);
    const product = products.find(p => String(p.ProductID) === String(productId));
    if (!product) {
      throw new Error('ไม่พบสินค้ารหัสนี้ในระบบ');
    }

    if (Number(product.Stock) < Number(quantity)) {
      throw new Error('สต็อกไม่เพียงพอ (คงเหลือ ' + product.Stock + ' ' + product.Unit + ')');
    }

    const newStock = adjustProductStock_(productId, -Number(quantity));

    recordInventoryMovement_( 
      productId,
      product.ProductName,
      'OUT',
      Number(quantity),
      reason.trim(),
      session.username
    );

    writeLog_(session.username, 'STOCK_OUT', 'เบิกสินค้าออก: ' + product.ProductName + ' จำนวน ' + quantity + ' เหตุผล: ' + reason);
    return buildResponse_(true, { newStock: newStock }, 'เบิกสินค้าออกจากคลังสำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== STOCK ADJUSTMENT ====================

/**
 * ปรับปรุงยอดสต็อก (Stock Adjustment) โดยตรง (กำหนดสต็อกนับจริง)
 * @param {string} token - Session token
 * @param {string} productId - รหัสสินค้า
 * @param {number} actualStock - สต็อกที่นับได้จริง
 * @param {string} reason - เหตุผลที่ต้องปรับสต็อก
 * @return {Object} buildResponse
 */
function stockAdjustment(token, productId, actualStock, reason) {
  try {
    const session = requirePermission_(token, 'Inventory', 'adjustment');

    validateRequired_(productId, 'รหัสสินค้า');
    validateNonNegativeNumber_(actualStock, 'จำนวนสต็อกนับจริง');
    validateRequired_(reason, 'เหตุผลการปรับสต็อก');

    const products = sheetToObjects_(SHEET_NAMES.PRODUCTS);
    const product = products.find(p => String(p.ProductID) === String(productId));
    if (!product) {
      throw new Error('ไม่พบสินค้ารหัสนี้ในระบบ');
    }

    const currentStock = Number(product.Stock) || 0;
    const diff = Number(actualStock) - currentStock;

    if (diff === 0) {
      throw new Error('จำนวนที่ระบุเท่ากับสต็อกปัจจุบันในระบบแล้ว');
    }

    const newStock = adjustProductStock_(productId, diff);
    const type = diff > 0 ? 'IN' : 'OUT';

    recordInventoryMovement_( 
      productId,
      product.ProductName,
      type,
      Math.abs(diff),
      'Adjustment: ' + reason.trim(),
      session.username
    );

    writeRequiredAuditLog_(session.username, 'STOCK_ADJUSTMENT', {
      entityType: 'Inventory', productId: productId, productName: product.ProductName,
      reason: reason.trim(), beforeStock: currentStock, adjustmentQuantity: diff,
      afterStock: newStock, performedAt: getCurrentTimestamp_()
    });
    return buildResponse_(true, { newStock: newStock }, 'ปรับปรุงยอดสต็อกสำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== RECORD MOVEMENT (ฟังก์ชันกลาง) ====================

/**
 * บันทึกประวัติการเคลื่อนไหวสต็อกลงในชีต Inventory
 * ฟังก์ชันกลางที่ใช้ร่วมกันโดย stockIn, stockOut, และ Order.gs (createOrder, cancelOrder)
 * @param {string} productId - รหัสสินค้า
 * @param {string} productName - ชื่อสินค้า
 * @param {string} type - ประเภทการเคลื่อนไหว: 'IN' (เข้า) หรือ 'OUT' (ออก)
 * @param {number} quantity - จำนวนที่เคลื่อนไหว (ค่าบวกเสมอ)
 * @param {string} reasonText - เหตุผล/หมายเหตุ
 * @param {string} username - ผู้ทำรายการ
 */
function recordInventoryMovement_(productId, productName, type, quantity, reasonText, username) {
  try {
    const sheet = getSheet_(SHEET_NAMES.INVENTORY);
    const inventoryId = 'INV' + new Date().getTime() + Math.floor(Math.random() * 1000);

    sheet.appendRow([
      inventoryId,
      productId,
      productName,
      type,
      quantity,
      reasonText,
      getCurrentTimestamp_(),
      username
    ]);
  } catch (error) {
    // การบันทึกประวัติล้มเหลวไม่ควรทำให้รายการหลัก (ขาย/รับเข้า/เบิกออก) ล้มเหลวตามไปด้วย
    Logger.log('recordInventoryMovement ผิดพลาด: ' + error.message);
  }
}

// ==================== READ HISTORY ====================

/**
 * ดึงประวัติการเคลื่อนไหวสต็อกทั้งหมด รองรับกรองตามสินค้าและประเภท
 * @param {string} token - Session token
 * @param {Object} filters - { productId, type, startDate, endDate } (ทุกฟิลด์เป็น optional)
 * @return {Object} buildResponse - data: Array ของประวัติการเคลื่อนไหว
 */
function getInventoryHistory(token, filters) {
  try {
    requirePermission_(token, 'Inventory', 'view');
    filters = filters || {};

    let history = sheetToObjects_(SHEET_NAMES.INVENTORY);

    if (filters.productId) {
      history = history.filter(h => String(h.ProductID) === String(filters.productId));
    }

    if (filters.type) {
      history = history.filter(h => String(h.Type) === String(filters.type));
    }

    if (filters.startDate) {
      const startDate = new Date(filters.startDate);
      startDate.setHours(0, 0, 0, 0);
      history = history.filter(h => new Date(h.Date) >= startDate);
    }

    if (filters.endDate) {
      const endDate = new Date(filters.endDate);
      endDate.setHours(23, 59, 59, 999);
      history = history.filter(h => new Date(h.Date) <= endDate);
    }

    // เรียงจากล่าสุดไปเก่าสุด
    history.sort((a, b) => new Date(b.Date) - new Date(a.Date));

    return buildResponse_(true, history, 'ดึงประวัติการเคลื่อนไหวสต็อกสำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

/**
 * ดึงประวัติการเคลื่อนไหวสต็อกของสินค้ารายตัว (ใช้แสดงในหน้ารายละเอียดสินค้า)
 * @param {string} token - Session token
 * @param {string} productId - รหัสสินค้า
 * @return {Object} buildResponse - data: Array ของประวัติการเคลื่อนไหว (10 รายการล่าสุด)
 */
function getProductInventoryHistory(token, productId) {
  try {
    requirePermission_(token, 'Inventory', 'view');
    validateRequired_(productId, 'รหัสสินค้า');

    const history = sheetToObjects_(SHEET_NAMES.INVENTORY)
      .filter(h => String(h.ProductID) === String(productId))
      .sort((a, b) => new Date(b.Date) - new Date(a.Date))
      .slice(0, 10);

    return buildResponse_(true, history, 'ดึงประวัติสินค้าสำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== TEST FUNCTION ====================

/**
 * ฟังก์ชันทดสอบ Inventory.gs ทั้งหมด (Stock In -> Stock Out -> ดูประวัติ)
 * รันจาก Apps Script Editor เพื่อตรวจสอบว่าระบบสต็อกทำงานถูกต้อง
 */
function testInventory_() {
  try {
    const loginResult = loginUser('admin', 'admin123');
    if (!loginResult.success) {
      Logger.log('Login ล้มเหลว: ' + loginResult.message);
      return;
    }
    const token = loginResult.data.token;

    // สร้างสินค้าทดสอบ
    const productResult = createProduct(token, {
      productName: 'สินค้าทดสอบสต็อก',
      category: 'ทดสอบ',
      unit: 'ชิ้น',
      costPrice: 30,
      sellPrice: 50,
      stock: 10,
      minStock: 5
    });
    if (!productResult.success) {
      Logger.log('สร้างสินค้าทดสอบล้มเหลว: ' + productResult.message);
      return;
    }
    const testProductId = productResult.data.productId;
    Logger.log('สร้างสินค้าทดสอบสำเร็จ สต็อกเริ่มต้น: 10');

    // ทดสอบรับสินค้าเข้า (+20)
    const stockInResult = stockIn(token, testProductId, 20, 'รับสินค้าจากซัพพลายเออร์ทดสอบ');
    Logger.log('ผลการรับสินค้าเข้า (ควรเป็น 30): ' + JSON.stringify(stockInResult));

    // ทดสอบเบิกสินค้าออก (-8)
    const stockOutResult = stockOut(token, testProductId, 8, 'สินค้าเสียหายจากการทดสอบ');
    Logger.log('ผลการเบิกสินค้าออก (ควรเป็น 22): ' + JSON.stringify(stockOutResult));

    // ทดสอบเบิกเกินสต็อก (ควรล้มเหลว)
    const stockOutFailResult = stockOut(token, testProductId, 999, 'ทดสอบเบิกเกิน');
    Logger.log('ผลการเบิกเกินสต็อก (ควรล้มเหลว): ' + JSON.stringify(stockOutFailResult));

    // ทดสอบดูประวัติการเคลื่อนไหว
    const historyResult = getProductInventoryHistory(token, testProductId);
    Logger.log('ประวัติการเคลื่อนไหว: ' + JSON.stringify(historyResult));

    // ล้างข้อมูลทดสอบ
    deleteProduct(token, testProductId);
    Logger.log('ลบสินค้าทดสอบเรียบร้อย');

  } catch (error) {
    Logger.log('การทดสอบล้มเหลว: ' + error.message);
  }
}
