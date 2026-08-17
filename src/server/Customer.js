/**
 * Customer.gs
 * ฟังก์ชัน CRUD (Create, Read, Update, Delete) สำหรับจัดการข้อมูลลูกค้า
 * ประกอบด้วย:
 * - getCustomerList: ดึงรายการลูกค้าทั้งหมด (รองรับค้นหา)
 * - getCustomerById: ดึงข้อมูลลูกค้ารายตัว
 * - createCustomer: เพิ่มลูกค้าใหม่
 * - updateCustomer: แก้ไขข้อมูลลูกค้า
 * - deleteCustomer: ลบลูกค้า (ตรวจสอบก่อนว่าไม่มีออเดอร์ผูกอยู่)
 */

// ==================== READ ====================

/**
 * ดึงรายการลูกค้าทั้งหมด รองรับการค้นหาด้วยชื่อ/เบอร์โทร/อีเมล
 * @param {string} token - Session token
 * @param {string} keyword - คำค้นหา - ส่งค่าว่างเพื่อดึงทั้งหมด
 * @return {Object} buildResponse - data: Array ของลูกค้า
 */
function getCustomerList(token, keyword) {
  try {
    const session = requirePermission_(token, 'Customers', 'view');

    let customers = sheetToObjects_(SHEET_NAMES.CUSTOMERS);

    if (keyword && String(keyword).trim() !== '') {
      const kw = String(keyword).trim().toLowerCase();
      customers = customers.filter(c =>
        String(c.CustomerName).toLowerCase().includes(kw) ||
        String(c.Phone).toLowerCase().includes(kw) ||
        String(c.Email).toLowerCase().includes(kw) ||
        String(c.CustomerID).toLowerCase().includes(kw)
      );
    }

    customers.sort((a, b) => String(a.CustomerName).localeCompare(String(b.CustomerName), 'th'));

    return buildResponse_(true, customers.map(customer => sanitizeCustomerForRole_(customer, session)), 'ดึงรายการลูกค้าสำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

/**
 * ดึงข้อมูลลูกค้ารายตัวด้วย CustomerID
 * @param {string} token - Session token
 * @param {string} customerId - รหัสลูกค้าที่ต้องการ
 * @return {Object} buildResponse - data: ข้อมูลลูกค้า 1 รายการ
 */
function getCustomerById(token, customerId) {
  try {
    const session = requirePermission_(token, 'Customers', 'view');
    validateRequired_(customerId, 'รหัสลูกค้า');

    const customers = sheetToObjects_(SHEET_NAMES.CUSTOMERS);
    const customer = customers.find(c => String(c.CustomerID) === String(customerId));

    if (!customer) {
      return buildResponse_(false, null, 'ไม่พบลูกค้ารหัสนี้');
    }

    return buildResponse_(true, sanitizeCustomerForRole_(customer, session), 'ดึงข้อมูลลูกค้าสำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== CREATE ====================

/**
 * เพิ่มลูกค้าใหม่เข้าระบบ
 * @param {string} token - Session token
 * @param {Object} customerData - { customerName, phone, email, address }
 * @return {Object} buildResponse - data: { customerId }
 */
function sanitizeCustomerForRole_(customer, session) {
  if (String(session.role) !== 'Stock') return customer;
  return {
    CustomerID: customer.CustomerID,
    CustomerName: customer.CustomerName,
    Phone: customer.Phone,
    Address: customer.Address
  };
}

function createCustomer(token, customerData) {
  try {
    const session = requirePermission_(token, 'Customers', 'create');

    validateRequired_(customerData.customerName, 'ชื่อลูกค้า');

    if (customerData.phone) {
      const phoneRegex = /^[0-9\-+() ]{6,15}$/;
      if (!phoneRegex.test(customerData.phone)) {
        throw new Error('รูปแบบเบอร์โทรศัพท์ไม่ถูกต้อง');
      }
    }

    if (customerData.email && !isValidEmail_(customerData.email)) {
      throw new Error('รูปแบบอีเมลไม่ถูกต้อง');
    }

    const newCustomerId = generateNextId_(SHEET_NAMES.CUSTOMERS, 'CustomerID', 'C');
    const sheet = getSheet_(SHEET_NAMES.CUSTOMERS);

    sheet.appendRow([
      newCustomerId,
      customerData.customerName.trim(),
      customerData.phone ? customerData.phone.trim() : '',
      customerData.email ? customerData.email.trim() : '',
      customerData.address ? customerData.address.trim() : '',
      getCurrentTimestamp_(), // CreatedAt
      getCurrentTimestamp_()  // UpdatedAt
    ]);

    writeLog_(session.username, 'CREATE_CUSTOMER', 'เพิ่มลูกค้า: ' + customerData.customerName);
    return buildResponse_(true, { customerId: newCustomerId }, 'เพิ่มลูกค้าสำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== UPDATE ====================

/**
 * แก้ไขข้อมูลลูกค้าที่มีอยู่แล้ว
 * @param {string} token - Session token
 * @param {string} customerId - รหัสลูกค้าที่ต้องการแก้ไข
 * @param {Object} customerData - { customerName, phone, email, address }
 * @return {Object} buildResponse
 */
function updateCustomer(token, customerId, customerData) {
  try {
    const session = requirePermission_(token, 'Customers', 'edit');

    validateRequired_(customerId, 'รหัสลูกค้า');
    validateRequired_(customerData.customerName, 'ชื่อลูกค้า');

    if (customerData.phone) {
      const phoneRegex = /^[0-9\-+() ]{6,15}$/;
      if (!phoneRegex.test(customerData.phone)) {
        throw new Error('รูปแบบเบอร์โทรศัพท์ไม่ถูกต้อง');
      }
    }

    if (customerData.email && !isValidEmail_(customerData.email)) {
      throw new Error('รูปแบบอีเมลไม่ถูกต้อง');
    }

    const rowIndex = findRowIndexById_(SHEET_NAMES.CUSTOMERS, 'CustomerID', customerId);
    if (rowIndex === -1) {
      throw new Error('ไม่พบลูกค้ารหัสนี้ในระบบ');
    }

    const sheet = getSheet_(SHEET_NAMES.CUSTOMERS);
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const createdAtCol = headers.indexOf('CreatedAt') + 1;
    const originalCreatedAt = sheet.getRange(rowIndex, createdAtCol).getValue();

    const rowData = [
      customerId,
      customerData.customerName.trim(),
      customerData.phone ? customerData.phone.trim() : '',
      customerData.email ? customerData.email.trim() : '',
      customerData.address ? customerData.address.trim() : '',
      originalCreatedAt,
      getCurrentTimestamp_() // UpdatedAt
    ];

    sheet.getRange(rowIndex, 1, 1, rowData.length).setValues([rowData]);

    writeLog_(session.username, 'UPDATE_CUSTOMER', 'แก้ไขลูกค้า: ' + customerData.customerName + ' (' + customerId + ')');
    return buildResponse_(true, null, 'แก้ไขข้อมูลลูกค้าสำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== DELETE ====================

/**
 * ลบลูกค้าออกจากระบบ (ตรวจสอบก่อนว่าไม่มีออเดอร์ผูกอยู่ ป้องกันข้อมูลไม่สอดคล้องกัน)
 * เฉพาะ Admin เท่านั้นที่ลบได้
 * @param {string} token - Session token (ต้องเป็น Admin)
 * @param {string} customerId - รหัสลูกค้าที่ต้องการลบ
 * @return {Object} buildResponse
 */
function deleteCustomer(token, customerId) {
  try {
    const session = requirePermission_(token, 'Customers', 'delete');
    validateRequired_(customerId, 'รหัสลูกค้า');

    // ตรวจสอบว่ามีออเดอร์ที่ผูกกับลูกค้ารายนี้อยู่หรือไม่
    const orders = sheetToObjects_(SHEET_NAMES.ORDERS);
    const hasOrders = orders.some(o => String(o.CustomerID) === String(customerId));

    if (hasOrders) {
      throw new Error('ไม่สามารถลบลูกค้ารายนี้ได้ เนื่องจากมีประวัติการสั่งซื้ออยู่ในระบบ');
    }

    const rowIndex = findRowIndexById_(SHEET_NAMES.CUSTOMERS, 'CustomerID', customerId);
    if (rowIndex === -1) {
      throw new Error('ไม่พบลูกค้ารหัสนี้ในระบบ');
    }

    const sheet = getSheet_(SHEET_NAMES.CUSTOMERS);
    sheet.deleteRow(rowIndex);

    writeLog_(session.username, 'DELETE_CUSTOMER', 'ลบลูกค้ารหัส: ' + customerId);
    return buildResponse_(true, null, 'ลบลูกค้าสำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== TEST FUNCTION ====================

/**
 * ฟังก์ชันทดสอบ Customer.gs ทั้งหมด (Create -> Read -> Update -> Delete)
 * รันจาก Apps Script Editor เพื่อตรวจสอบว่าระบบ CRUD ลูกค้าทำงานถูกต้อง
 */
function testCustomer_() {
  try {
    const loginResult = loginUser('admin', 'admin123');
    if (!loginResult.success) {
      Logger.log('Login ล้มเหลว: ' + loginResult.message);
      return;
    }
    const token = loginResult.data.token;

    // ทดสอบ Create
    const createResult = createCustomer(token, {
      customerName: 'ลูกค้าทดสอบ',
      phone: '081-234-5678',
      email: 'test@example.com',
      address: '123 ถนนทดสอบ กรุงเทพฯ'
    });
    Logger.log('ผลการเพิ่มลูกค้า: ' + JSON.stringify(createResult));

    if (!createResult.success) return;
    const testCustomerId = createResult.data.customerId;

    // ทดสอบ Read
    const getResult = getCustomerById(token, testCustomerId);
    Logger.log('ผลการดึงข้อมูลลูกค้า: ' + JSON.stringify(getResult));

    // ทดสอบ Update
    const updateResult = updateCustomer(token, testCustomerId, {
      customerName: 'ลูกค้าทดสอบ (แก้ไขแล้ว)',
      phone: '089-999-9999',
      email: 'test2@example.com',
      address: '456 ถนนใหม่ กรุงเทพฯ'
    });
    Logger.log('ผลการแก้ไขลูกค้า: ' + JSON.stringify(updateResult));

    // ทดสอบ List + Search
    const listResult = getCustomerList(token, 'ทดสอบ');
    Logger.log('ผลการค้นหาลูกค้า: ' + JSON.stringify(listResult));

    // ทดสอบ Delete
    const deleteResult = deleteCustomer(token, testCustomerId);
    Logger.log('ผลการลบลูกค้า: ' + JSON.stringify(deleteResult));

  } catch (error) {
    Logger.log('การทดสอบล้มเหลว: ' + error.message);
  }
}

// ==================== MIGRATION ====================

/**
 * Migration Script สำหรับเพิ่มคอลัมน์ UpdatedAt ให้ Customers
 * แทรกลงเป็นคอลัมน์สุดท้าย
 */
function migrateCustomersUpdatedAt_() {
  try {
    const sheet = getSheet_(SHEET_NAMES.CUSTOMERS);
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    
    if (headers.includes('UpdatedAt')) {
      Logger.log('มีคอลัมน์ UpdatedAt อยู่แล้ว ไม่ต้องทำอะไรเพิ่ม');
      return;
    }

    const lastCol = sheet.getLastColumn();
    const lastRow = sheet.getLastRow();
    
    // Set Header
    sheet.getRange(1, lastCol + 1).setValue('UpdatedAt');
    
    // Copy CreatedAt to UpdatedAt for existing rows
    if (lastRow > 1) {
      const createdAtCol = headers.indexOf('CreatedAt') + 1;
      const createdAtValues = sheet.getRange(2, createdAtCol, lastRow - 1, 1).getValues();
      sheet.getRange(2, lastCol + 1, lastRow - 1, 1).setValues(createdAtValues);
    }
    
    Logger.log('Migration Customers UpdatedAt สำเร็จ');
  } catch (error) {
    Logger.log('Migration ล้มเหลว: ' + error.message);
  }
}
