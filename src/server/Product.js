/**
 * Product.gs
 * ฟังก์ชัน CRUD (Create, Read, Update, Delete) สำหรับจัดการสินค้า
 * ประกอบด้วย:
 * - getProductList: ดึงรายการสินค้าทั้งหมด (รองรับค้นหา)
 * - getProductById: ดึงข้อมูลสินค้ารายตัว
 * - createProduct: เพิ่มสินค้าใหม่
 * - updateProduct: แก้ไขข้อมูลสินค้า
 * - deleteProduct: ลบสินค้า (Soft Delete - เปลี่ยนสถานะเป็น Inactive)
 * - adjustProductStock: ปรับสต็อกสินค้า (ใช้ร่วมกับ Order/Inventory)
 */

// ==================== READ ====================

/**
 * ดึงรายการสินค้าทั้งหมด รองรับการค้นหาด้วยชื่อ/หมวดหมู่
 * @param {string} token - Session token
 * @param {string} keyword - คำค้นหา (ค้นหาจากชื่อสินค้าหรือหมวดหมู่) - ส่งค่าว่างเพื่อดึงทั้งหมด
 * @return {Object} buildResponse - data: Array ของสินค้า
 */
function getProductList(token, keyword) {
  try {
    requirePermission_(token, 'Products', 'view');

    let products = sheetToObjects_(SHEET_NAMES.PRODUCTS);

    // กรองเฉพาะสินค้าที่ยัง Active (ไม่แสดงสินค้าที่ถูกลบแบบ Soft Delete)
    products = products.filter(p => String(p.Status).trim() === 'Active');

    if (keyword && String(keyword).trim() !== '') {
      const kw = String(keyword).trim().toLowerCase();
      products = products.filter(p =>
        String(p.ProductName).toLowerCase().includes(kw) ||
        String(p.Category).toLowerCase().includes(kw) ||
        String(p.ProductID).toLowerCase().includes(kw)
      );
    }

    // เรียงตามชื่อสินค้า
    products.sort((a, b) => String(a.ProductName).localeCompare(String(b.ProductName), 'th'));

    return buildResponse_(true, products, 'ดึงรายการสินค้าสำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

/**
 * ดึงข้อมูลสินค้ารายตัวด้วย ProductID
 * @param {string} token - Session token
 * @param {string} productId - รหัสสินค้าที่ต้องการ
 * @return {Object} buildResponse - data: ข้อมูลสินค้า 1 รายการ
 */
function getProductById(token, productId) {
  try {
    requirePermission_(token, 'Products', 'view');
    validateRequired_(productId, 'รหัสสินค้า');

    const products = sheetToObjects_(SHEET_NAMES.PRODUCTS);
    const product = products.find(p => String(p.ProductID) === String(productId));

    if (!product) {
      return buildResponse_(false, null, 'ไม่พบสินค้ารหัสนี้');
    }

    return buildResponse_(true, product, 'ดึงข้อมูลสินค้าสำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== CREATE ====================

/**
 * เพิ่มสินค้าใหม่เข้าระบบ
 * @param {string} token - Session token
 * @param {Object} productData - { productName, category, unit, costPrice, sellPrice, stock, minStock }
 * @return {Object} buildResponse - data: { productId }
 */
function createProduct(token, productData) {
  try {
    const session = requirePermission_(token, 'Products', 'create');

    // ---- Validation ----
    validateRequired_(productData.productName, 'ชื่อสินค้า');
    validateRequired_(productData.unit, 'หน่วยนับ');
    validatePositiveNumber_(productData.costPrice, 'ราคาทุน');
    validatePositiveNumber_(productData.sellPrice, 'ราคาขาย');
    validatePositiveNumber_(productData.stock, 'จำนวนสต็อก');
    validatePositiveNumber_(productData.minStock, 'สต็อกขั้นต่ำ');

    if (Number(productData.sellPrice) < Number(productData.costPrice)) {
      throw new Error('ราคาขายไม่ควรต่ำกว่าราคาทุน กรุณาตรวจสอบอีกครั้ง');
    }

    const newProductId = generateNextId_(SHEET_NAMES.PRODUCTS, 'ProductID', 'P');
    const sheet = getSheet_(SHEET_NAMES.PRODUCTS);
    const now = getCurrentTimestamp_();

    sheet.appendRow([
      newProductId,
      productData.sku ? String(productData.sku).trim() : '-',
      productData.productName.trim(),
      productData.category ? productData.category.trim() : '-',
      productData.unit.trim(),
      Number(productData.costPrice),
      Number(productData.sellPrice),
      Number(productData.stock),
      Number(productData.minStock),
      'Active',
      now,
      now
    ]);

    writeLog_(session.username, 'CREATE_PRODUCT', 'เพิ่มสินค้า: ' + productData.productName);
    return buildResponse_(true, { productId: newProductId }, 'เพิ่มสินค้าสำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== UPDATE ====================

/**
 * แก้ไขข้อมูลสินค้าที่มีอยู่แล้ว
 * @param {string} token - Session token
 * @param {string} productId - รหัสสินค้าที่ต้องการแก้ไข
 * @param {Object} productData - { productName, category, unit, costPrice, sellPrice, stock, minStock }
 * @return {Object} buildResponse
 */
function updateProduct(token, productId, productData) {
  try {
    const session = requirePermission_(token, 'Products', 'edit');

    validateRequired_(productId, 'รหัสสินค้า');
    validateRequired_(productData.productName, 'ชื่อสินค้า');
    validateRequired_(productData.unit, 'หน่วยนับ');
    validatePositiveNumber_(productData.costPrice, 'ราคาทุน');
    validatePositiveNumber_(productData.sellPrice, 'ราคาขาย');
    validatePositiveNumber_(productData.stock, 'จำนวนสต็อก');
    validatePositiveNumber_(productData.minStock, 'สต็อกขั้นต่ำ');

    const rowIndex = findRowIndexById_(SHEET_NAMES.PRODUCTS, 'ProductID', productId);
    if (rowIndex === -1) {
      throw new Error('ไม่พบสินค้ารหัสนี้ในระบบ');
    }

    const existingProduct = sheetToObjects_(SHEET_NAMES.PRODUCTS)
      .find(product => String(product.ProductID) === String(productId));
    const requestedStatus = String(productData.status || (existingProduct && existingProduct.Status) || 'Active').trim();
    if (!['Active', 'Inactive'].includes(requestedStatus)) throw new Error('สถานะสินค้าไม่ถูกต้อง');
    if (existingProduct && String(existingProduct.Status).trim() !== requestedStatus) {
      requirePermission_(token, 'Products', requestedStatus === 'Active' ? 'activate' : 'deactivate');
    }

    const sheet = getSheet_(SHEET_NAMES.PRODUCTS);
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];

    const rowData = [
      productId,
      productData.sku ? String(productData.sku).trim() : '-',
      productData.productName.trim(),
      productData.category ? productData.category.trim() : '-',
      productData.unit.trim(),
      Number(productData.costPrice),
      Number(productData.sellPrice),
      Number(productData.stock),
      Number(productData.minStock),
      requestedStatus,
      sheet.getRange(rowIndex, headers.indexOf('CreatedAt') + 1).getValue(), // คงค่า CreatedAt เดิม
      getCurrentTimestamp_()
    ];

    sheet.getRange(rowIndex, 1, 1, rowData.length).setValues([rowData]);

    writeLog_(session.username, 'UPDATE_PRODUCT', 'แก้ไขสินค้า: ' + productData.productName + ' (' + productId + ')');
    return buildResponse_(true, null, 'แก้ไขข้อมูลสินค้าสำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== DELETE (SOFT DELETE) ====================

/**
 * ลบสินค้าออกจากระบบ (Soft Delete - เปลี่ยนสถานะเป็น Inactive แทนการลบแถวจริง)
 * เพื่อรักษาความสมบูรณ์ของประวัติออเดอร์เก่าที่อ้างอิงสินค้านี้อยู่
 * เฉพาะ Admin เท่านั้นที่ลบได้
 * @param {string} token - Session token (ต้องเป็น Admin)
 * @param {string} productId - รหัสสินค้าที่ต้องการลบ
 * @return {Object} buildResponse
 */
function deleteProduct(token, productId) {
  try {
    const session = requirePermission_(token, 'Products', 'delete');
    validateRequired_(productId, 'รหัสสินค้า');

    const rowIndex = findRowIndexById_(SHEET_NAMES.PRODUCTS, 'ProductID', productId);
    if (rowIndex === -1) {
      throw new Error('ไม่พบสินค้ารหัสนี้ในระบบ');
    }

    const sheet = getSheet_(SHEET_NAMES.PRODUCTS);
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const statusCol = headers.indexOf('Status') + 1;
    const updatedAtCol = headers.indexOf('UpdatedAt') + 1;

    sheet.getRange(rowIndex, statusCol).setValue('Inactive');
    sheet.getRange(rowIndex, updatedAtCol).setValue(getCurrentTimestamp_());

    writeLog_(session.username, 'DELETE_PRODUCT', 'ลบสินค้ารหัส: ' + productId);
    return buildResponse_(true, null, 'ลบสินค้าสำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== STOCK ADJUSTMENT (ใช้ร่วมกับ Order.gs และ Inventory.gs) ====================

/**
 * ปรับจำนวนสต็อกสินค้า (บวกหรือลบ) - ฟังก์ชันกลางที่ใช้ร่วมกันหลายโมดูล
 * @param {string} productId - รหัสสินค้า
 * @param {number} quantityChange - จำนวนที่ต้องการเปลี่ยนแปลง (ค่าลบ = ตัดออก, ค่าบวก = เพิ่มเข้า)
 * @throws {Error} ถ้าไม่พบสินค้า หรือสต็อกจะติดลบ
 * @return {number} จำนวนสต็อกใหม่หลังปรับ
 */
function adjustProductStock_(productId, quantityChange) {
  const rowIndex = findRowIndexById_(SHEET_NAMES.PRODUCTS, 'ProductID', productId);
  if (rowIndex === -1) {
    throw new Error('ไม่พบสินค้ารหัส: ' + productId);
  }

  const sheet = getSheet_(SHEET_NAMES.PRODUCTS);
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const stockCol = headers.indexOf('Stock') + 1;
  const updatedAtCol = headers.indexOf('UpdatedAt') + 1;

  const currentStock = Number(sheet.getRange(rowIndex, stockCol).getValue()) || 0;
  const newStock = currentStock + quantityChange;

  if (newStock < 0) {
    throw new Error('สต็อกสินค้าไม่เพียงพอ (คงเหลือ ' + currentStock + ' แต่ต้องการตัด ' + Math.abs(quantityChange) + ')');
  }

  sheet.getRange(rowIndex, stockCol).setValue(newStock);
  sheet.getRange(rowIndex, updatedAtCol).setValue(getCurrentTimestamp_());

  return newStock;
}

/**
 * ดึงรายการหมวดหมู่สินค้าทั้งหมดที่มีในระบบ (ไม่ซ้ำกัน) ใช้สำหรับ Dropdown filter
 * *อัปเดต Phase 4: ดึงจาก Sheet Categories โดยตรง
 * @param {string} token - Session token
 * @return {Object} buildResponse - data: Array ของชื่อหมวดหมู่
 */
function getProductCategories(token) {
  try {
    requirePermission_(token, 'Categories', 'view');
    const categories = sheetToObjects_(SHEET_NAMES.CATEGORIES);
    const catNames = categories.map(c => c.CategoryName).filter(c => c && c !== '-');
    catNames.sort((a, b) => String(a).localeCompare(String(b), 'th'));
    return buildResponse_(true, catNames, 'ดึงหมวดหมู่สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== MIGRATION ====================

/**
 * Migration Script สำหรับเพิ่มคอลัมน์ SKU ให้ Products
 * แทรกลงเป็นคอลัมน์ที่ 2 (ต่อจาก ProductID)
 */
function migrateProductsSKU_() {
  try {
    const sheet = getSheet_(SHEET_NAMES.PRODUCTS);
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    
    if (headers.includes('SKU')) {
      Logger.log('มีคอลัมน์ SKU อยู่แล้ว ไม่ต้องทำอะไรเพิ่ม');
      return;
    }

    // Insert column after ProductID (Column 1)
    sheet.insertColumnAfter(1);
    
    // Set Header
    sheet.getRange(1, 2).setValue('SKU');
    
    // Fill with '-'
    const lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      const fillValues = Array(lastRow - 1).fill(['-']);
      sheet.getRange(2, 2, lastRow - 1, 1).setValues(fillValues);
    }
    
    Logger.log('Migration Products SKU สำเร็จ: เพิ่มคอลัมน์ SKU แล้ว');
  } catch (error) {
    Logger.log('Migration ล้มเหลว: ' + error.message);
  }
}

// ==================== TEST FUNCTION ====================

/**
 * ฟังก์ชันทดสอบ Product.gs ทั้งหมด (Create -> Read -> Update -> Delete)
 * รันจาก Apps Script Editor เพื่อตรวจสอบว่าระบบ CRUD สินค้าทำงานถูกต้อง
 */
function testProduct_() {
  try {
    const loginResult = loginUser('admin', 'admin123');
    if (!loginResult.success) {
      Logger.log('Login ล้มเหลว: ' + loginResult.message);
      return;
    }
    const token = loginResult.data.token;

    // ทดสอบ Create
    const createResult = createProduct(token, {
      productName: 'สินค้าทดสอบ',
      category: 'ทดสอบ',
      unit: 'ชิ้น',
      costPrice: 50,
      sellPrice: 80,
      stock: 100,
      minStock: 10
    });
    Logger.log('ผลการเพิ่มสินค้า: ' + JSON.stringify(createResult));

    if (!createResult.success) return;
    const testProductId = createResult.data.productId;

    // ทดสอบ Read
    const getResult = getProductById(token, testProductId);
    Logger.log('ผลการดึงข้อมูลสินค้า: ' + JSON.stringify(getResult));

    // ทดสอบ Update
    const updateResult = updateProduct(token, testProductId, {
      productName: 'สินค้าทดสอบ (แก้ไขแล้ว)',
      category: 'ทดสอบ',
      unit: 'ชิ้น',
      costPrice: 55,
      sellPrice: 90,
      stock: 95,
      minStock: 10
    });
    Logger.log('ผลการแก้ไขสินค้า: ' + JSON.stringify(updateResult));

    // ทดสอบ List + Search
    const listResult = getProductList(token, 'ทดสอบ');
    Logger.log('ผลการค้นหาสินค้า: ' + JSON.stringify(listResult));

    // ทดสอบ Adjust Stock
    const newStock = adjustProductStock_(testProductId, -5);
    Logger.log('สต็อกหลังปรับ (ควรเป็น 90): ' + newStock);

    // ทดสอบ Delete
    const deleteResult = deleteProduct(token, testProductId);
    Logger.log('ผลการลบสินค้า: ' + JSON.stringify(deleteResult));

  } catch (error) {
    Logger.log('การทดสอบล้มเหลว: ' + error.message);
  }
}
