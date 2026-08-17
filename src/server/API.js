/**
 * API.gs
 * REST API endpoints สำหรับให้ระบบภายนอกเรียกใช้งาน
 * รองรับ: GET Products, GET Customers, GET Orders, POST Orders, PUT Products, DELETE Products
 *
 * การยืนยันตัวตน: ใช้ API Key แบบง่าย (ส่งผ่าน parameter 'apiKey') แทนระบบ Session
 * เนื่องจาก REST API เรียกจากภายนอกไม่มี browser session เหมือนหน้าเว็บปกติ
 *
 * รูปแบบการเรียกใช้งาน:
 * - GET  {WEB_APP_URL}?api=products&apiKey=YOUR_KEY
 * - GET  {WEB_APP_URL}?api=customers&apiKey=YOUR_KEY
 * - GET  {WEB_APP_URL}?api=orders&apiKey=YOUR_KEY
 * - POST {WEB_APP_URL} พร้อม body JSON: { apiKey, api: 'orders', action: 'create', data: {...} }
 * - POST {WEB_APP_URL} พร้อม body JSON: { apiKey, api: 'products', action: 'update', productId, data: {...} }
 * - POST {WEB_APP_URL} พร้อม body JSON: { apiKey, api: 'products', action: 'delete', productId }
 */

// ==================== API KEY CONFIGURATION ====================

/**
 * API Key สำหรับยืนยันตัวตนของระบบภายนอกที่เรียกใช้ REST API
 * เก็บไว้ใน Script Properties แทนการ hardcode ในโค้ด
 * ตั้งค่าครั้งแรกด้วยการรัน setupApiKey() หรือตั้งค่าใน Script Properties ด้วยมือ
 */
function getApiSecretKey_() {
  const key = PropertiesService.getScriptProperties().getProperty('API_SECRET_KEY');
  if (!key) {
    throw new Error('API Key ยังไม่ได้ตั้งค่า กรุณารัน setupApiKey() ก่อน');
  }
  return key;
}

/**
 * ตั้งค่า API Key ใน Script Properties (รันครั้งเดียวตอนตั้งค่าระบบ)
 * @param {string} newKey - API Key ใหม่ที่ต้องการตั้งค่า (ควรยาวอย่างน้อย 32 ตัวอักษร)
 */
function setupApiKey(token, newKey) {
  const session = requirePermission_(token, 'API / Webhook', 'manage');
  if (!newKey || String(newKey).length < 16) {
    Logger.log('ความผิดพลาด: API Key ต้องมีความยาวอย่างน้อย 16 ตัวอักษร');
    return;
  }
  PropertiesService.getScriptProperties().setProperty('API_SECRET_KEY', newKey);
  writeRequiredAuditLog_(session.username, 'ROTATE_API_KEY', { entityType: 'API / Webhook' });
  Logger.log('API Key ตั้งค่าสำเร็จแล้ว');
}

/**
 * ตรวจสอบความถูกต้องของ API Key
 * @param {string} providedKey - API Key ที่ส่งเข้ามาจาก request
 * @throws {Error} ถ้า API Key ไม่ถูกต้อง
 */
function verifyApiKey_(providedKey) {
  if (!providedKey || String(providedKey) !== getApiSecretKey_()) {
    throw new Error('API Key ไม่ถูกต้องหรือไม่ได้ระบุ');
  }
}

/**
 * สร้าง JSON Response มาตรฐานสำหรับ REST API (ต่างจาก buildResponse ที่ใช้ในหน้าเว็บ
 * เพราะ REST API ต้องคืนค่าเป็น ContentService.TextOutput ไม่ใช่ Object ธรรมดา)
 * @param {boolean} success - สถานะความสำเร็จ
 * @param {*} data - ข้อมูลที่ต้องการส่งกลับ
 * @param {string} message - ข้อความแจ้งผล
 * @param {number} httpStatus - HTTP status code (ใช้แค่ในเนื้อหา JSON เนื่องจาก Apps Script ไม่รองรับการตั้งค่า HTTP status code จริงได้อย่างสมบูรณ์)
 * @return {ContentService.TextOutput} JSON response
 */
function apiResponse_(success, data, message, httpStatus) {
  const responseBody = {
    success: success,
    status: httpStatus || (success ? 200 : 400),
    data: data || null,
    message: message || ''
  };

  return ContentService
    .createTextOutput(JSON.stringify(responseBody))
    .setMimeType(ContentService.MimeType.JSON);
}

// ==================== GET ROUTER (เรียกจาก doGet ใน Code.gs) ====================

/**
 * Router สำหรับจัดการ GET request ทั้งหมดของ REST API
 * ถูกเรียกจาก doGet() ใน Code.gs เมื่อพบ parameter ?api=...
 * @param {Object} e - Event object จาก doGet
 * @return {ContentService.TextOutput} JSON response
 */
function handleApiGet(e) {
  try {
    const apiKey = e.parameter.apiKey;
    verifyApiKey_(apiKey);

    const resource = e.parameter.api;

    switch (resource) {
      case 'products':
        return apiGetProducts_(e);
      case 'customers':
        return apiGetCustomers_(e);
      case 'orders':
        return apiGetOrders_(e);
      default:
        return apiResponse_(false, null, 'ไม่พบ API endpoint: ' + resource, 404);
    }
  } catch (error) {
    return apiResponse_(false, null, error.message, 401);
  }
}

/**
 * GET /products - ดึงรายการสินค้าทั้งหมด (รองรับ ?keyword= สำหรับค้นหา)
 * @param {Object} e - Event object
 * @return {ContentService.TextOutput} JSON response
 */
function apiGetProducts_(e) {
  const keyword = e.parameter.keyword || '';
  let products = sheetToObjects_(SHEET_NAMES.PRODUCTS).filter(p => String(p.Status).trim() === 'Active');

  if (keyword) {
    const kw = keyword.toLowerCase();
    products = products.filter(p =>
      String(p.ProductName).toLowerCase().includes(kw) ||
      String(p.ProductID).toLowerCase().includes(kw)
    );
  }

  return apiResponse_(true, products, 'ดึงรายการสินค้าสำเร็จ', 200);
}

/**
 * GET /customers - ดึงรายการลูกค้าทั้งหมด (รองรับ ?keyword= สำหรับค้นหา)
 * @param {Object} e - Event object
 * @return {ContentService.TextOutput} JSON response
 */
function apiGetCustomers_(e) {
  const keyword = e.parameter.keyword || '';
  let customers = sheetToObjects_(SHEET_NAMES.CUSTOMERS);

  if (keyword) {
    const kw = keyword.toLowerCase();
    customers = customers.filter(c =>
      String(c.CustomerName).toLowerCase().includes(kw) ||
      String(c.CustomerID).toLowerCase().includes(kw)
    );
  }

  return apiResponse_(true, customers, 'ดึงรายการลูกค้าสำเร็จ', 200);
}

/**
 * GET /orders - ดึงรายการออเดอร์ทั้งหมด (รองรับ ?startDate=&endDate=&status= สำหรับกรอง)
 * @param {Object} e - Event object
 * @return {ContentService.TextOutput} JSON response
 */
function apiGetOrders_(e) {
  let orders = sheetToObjects_(SHEET_NAMES.ORDERS);

  if (e.parameter.status) {
    orders = orders.filter(o => String(o.Status) === String(e.parameter.status));
  }
  if (e.parameter.startDate) {
    const start = new Date(e.parameter.startDate);
    orders = orders.filter(o => new Date(o.OrderDate) >= start);
  }
  if (e.parameter.endDate) {
    const end = new Date(e.parameter.endDate);
    end.setHours(23, 59, 59, 999);
    orders = orders.filter(o => new Date(o.OrderDate) <= end);
  }

  orders.sort((a, b) => new Date(b.OrderDate) - new Date(a.OrderDate));

  // ถ้าระบุ orderId เจาะจง ให้แนบรายการสินค้าของออเดอร์นั้นมาด้วย
  if (e.parameter.orderId) {
    const order = orders.find(o => String(o.OrderID) === String(e.parameter.orderId));
    if (!order) {
      return apiResponse_(false, null, 'ไม่พบออเดอร์รหัสนี้', 404);
    }
    const items = sheetToObjects_(SHEET_NAMES.ORDER_ITEMS).filter(item => String(item.OrderID) === String(order.OrderID));
    return apiResponse_(true, { order: order, items: items }, 'ดึงรายละเอียดออเดอร์สำเร็จ', 200);
  }

  return apiResponse_(true, orders, 'ดึงรายการออเดอร์สำเร็จ', 200);
}

// ==================== POST ROUTER (doPost) ====================

/**
 * ฟังก์ชันหลักที่ Google Apps Script เรียกเมื่อมีการ "POST" มาที่ Web App
 * ใช้จัดการ POST (สร้างออเดอร์), PUT (แก้ไขสินค้า - จำลองผ่าน action), และ DELETE (ลบสินค้า - จำลองผ่าน action)
 * เนื่องจาก Web App ของ Apps Script รองรับ HTTP Method จริงแค่ GET และ POST เท่านั้น
 * จึงต้องจำลอง PUT/DELETE ผ่านฟิลด์ 'action' ในเนื้อหา JSON ที่ส่งมาทาง POST
 * @param {Object} e - Event object ที่มี e.postData.contents เป็น JSON string
 * @return {ContentService.TextOutput} JSON response
 */
function doPost(e) {
  try {
    // Browser login/logout forms are form-encoded and must be handled before
    // the JSON API router.  API requests continue through the existing path.
    const formAction = e && e.parameter && String(e.parameter.action || '').trim();
    if (['login', 'change-password', 'logout'].includes(formAction)) {
      return handleWebFormPost_(e);
    }

    if (!e || !e.postData || !e.postData.contents) {
      return apiResponse_(false, null, 'ไม่พบข้อมูลที่ส่งมา (request body ว่างเปล่า)', 400);
    }

    let requestBody;
    try {
      requestBody = JSON.parse(e.postData.contents);
    } catch (parseError) {
      return apiResponse_(false, null, 'รูปแบบ JSON ไม่ถูกต้อง', 400);
    }

    verifyApiKey_(requestBody.apiKey);

    const resource = requestBody.api;
    const action = requestBody.action;

    if (resource === 'orders' && (!action || action === 'create')) {
      return apiCreateOrder_(requestBody);
    }

    if (resource === 'products') {
      if (action === 'update') {
        return apiUpdateProduct_(requestBody);
      }
      if (action === 'delete') {
        return apiDeleteProduct_(requestBody);
      }
      if (action === 'create') {
        return apiCreateProduct_(requestBody);
      }
    }

    return apiResponse_(false, null, 'ไม่พบ action ที่ตรงกัน (resource: ' + resource + ', action: ' + action + ')', 404);

  } catch (error) {
    return apiResponse_(false, null, error.message, 401);
  }
}

/**
 * POST /orders - สร้างออเดอร์ใหม่ผ่าน REST API
 * ใช้ระบบผู้ใช้ 'API' เป็นผู้สร้างรายการ (แทน session ของผู้ใช้จริงในหน้าเว็บ)
 * @param {Object} requestBody - { apiKey, api, action, data: { customerId, items } }
 * @return {ContentService.TextOutput} JSON response
 */
function apiCreateOrder_(requestBody) {
  try {
    const data = requestBody.data;
    if (!data) {
      return apiResponse_(false, null, 'ไม่พบข้อมูลออเดอร์ (data)', 400);
    }

    // สร้าง "API session" จำลอง เพื่อใช้ฟังก์ชันภายในร่วมกับหน้าเว็บโดยไม่ต้องเขียนโค้ดตัดสต็อกซ้ำ
    const result = createOrderInternalApi_(data, 'API_EXTERNAL');

    if (result.success) {
      return apiResponse_(true, result.data, result.message, 201);
    }
    return apiResponse_(false, null, result.message, 400);
  } catch (error) {
    return apiResponse_(false, null, error.message, 500);
  }
}

/**
 * ฟังก์ชันภายในสำหรับสร้างออเดอร์ โดยไม่ผูกกับ Session token ของหน้าเว็บ
 * ใช้ตรรกะเดียวกับ createOrder() ใน Order.gs แต่ข้ามการตรวจสอบ requireLogin
 * @param {Object} orderData - { customerId, items }
 * @param {string} createdByUsername - ชื่อผู้ใช้ที่บันทึกว่าเป็นผู้สร้าง (สำหรับ Log)
 * @return {Object} buildResponse
 */
function createOrderInternalApi_(orderData, createdByUsername) {
  const stockChangesApplied = [];

  try {
    validateRequired_(orderData.customerId, 'ลูกค้า');
    if (!orderData.items || !Array.isArray(orderData.items) || orderData.items.length === 0) {
      throw new Error('กรุณาระบุสินค้าอย่างน้อย 1 รายการ');
    }

    const customers = sheetToObjects_(SHEET_NAMES.CUSTOMERS);
    const customer = customers.find(c => String(c.CustomerID) === String(orderData.customerId));
    if (!customer) {
      throw new Error('ไม่พบข้อมูลลูกค้ารายนี้');
    }

    const products = sheetToObjects_(SHEET_NAMES.PRODUCTS);
    const orderItemsDetail = [];
    let totalAmount = 0;

    for (const item of orderData.items) {
      validateRequired_(item.productId, 'รหัสสินค้า');
      validatePositiveNumber_(item.quantity, 'จำนวนสินค้า');

      const product = products.find(p => String(p.ProductID) === String(item.productId));
      if (!product) {
        throw new Error('ไม่พบสินค้ารหัส: ' + item.productId);
      }
      if (String(product.Status).trim() !== 'Active') {
        throw new Error('สินค้า "' + product.ProductName + '" ไม่ได้เปิดใช้งาน');
      }
      if (Number(product.Stock) < Number(item.quantity)) {
        throw new Error('สินค้า "' + product.ProductName + '" มีสต็อกไม่เพียงพอ');
      }

      const subtotal = Number(product.SellPrice) * Number(item.quantity);
      totalAmount += subtotal;

      orderItemsDetail.push({
        productId: product.ProductID,
        productName: product.ProductName,
        quantity: Number(item.quantity),
        price: Number(product.SellPrice),
        subtotal: subtotal
      });
    }

    try {
      for (const item of orderItemsDetail) {
        adjustProductStock_(item.productId, -item.quantity);
        stockChangesApplied.push({ productId: item.productId, quantity: item.quantity });
      }
    } catch (stockError) {
      rollbackStockChanges_(stockChangesApplied);
      throw new Error('ไม่สามารถตัดสต็อกได้: ' + stockError.message);
    }

    const newOrderId = generateNextId_(SHEET_NAMES.ORDERS, 'OrderID', 'O');
    const now = getCurrentTimestamp_();
    const ordersSheet = getSheet_(SHEET_NAMES.ORDERS);

    ordersSheet.appendRow([
      newOrderId, customer.CustomerID, customer.CustomerName, now, totalAmount, 'Completed', createdByUsername, now
    ]);

    const orderItemsSheet = getSheet_(SHEET_NAMES.ORDER_ITEMS);
    orderItemsDetail.forEach(item => {
      const orderItemId = Utilities.getUuid();
      orderItemsSheet.appendRow([orderItemId, newOrderId, item.productId, item.productName, item.quantity, item.price, item.subtotal]);
    });

    orderItemsDetail.forEach(item => {
      recordInventoryMovement_(item.productId, item.productName, 'OUT', item.quantity, 'ขายสินค้า (API) - ออเดอร์ ' + newOrderId, createdByUsername);
    });

    writeLog_(createdByUsername, 'CREATE_ORDER_API', 'สร้างออเดอร์ผ่าน API: ' + newOrderId);

    return buildResponse_(true, { orderId: newOrderId, totalAmount: totalAmount }, 'สร้างออเดอร์สำเร็จ');

  } catch (error) {
    if (stockChangesApplied.length > 0) {
      rollbackStockChanges_(stockChangesApplied);
    }
    return buildResponse_(false, null, error.message);
  }
}

/**
 * POST /products (action: create) - เพิ่มสินค้าใหม่ผ่าน REST API
 * @param {Object} requestBody - { apiKey, api, action, data: {...} }
 * @return {ContentService.TextOutput} JSON response
 */
function apiCreateProduct_(requestBody) {
  try {
    const data = requestBody.data;
    if (!data) {
      return apiResponse_(false, null, 'ไม่พบข้อมูลสินค้า (data)', 400);
    }

    validateRequired_(data.productName, 'ชื่อสินค้า');
    validateRequired_(data.unit, 'หน่วยนับ');
    validatePositiveNumber_(data.costPrice, 'ราคาทุน');
    validatePositiveNumber_(data.sellPrice, 'ราคาขาย');
    validatePositiveNumber_(data.stock, 'จำนวนสต็อก');
    validatePositiveNumber_(data.minStock, 'สต็อกขั้นต่ำ');

    const newProductId = generateNextId_(SHEET_NAMES.PRODUCTS, 'ProductID', 'P');
    const sheet = getSheet_(SHEET_NAMES.PRODUCTS);
    const now = getCurrentTimestamp_();

    sheet.appendRow([
      newProductId, data.productName.trim(), data.category || '-', data.unit.trim(),
      Number(data.costPrice), Number(data.sellPrice), Number(data.stock), Number(data.minStock),
      'Active', now, now
    ]);

    writeLog_('API_EXTERNAL', 'CREATE_PRODUCT_API', 'เพิ่มสินค้าผ่าน API: ' + data.productName);
    return apiResponse_(true, { productId: newProductId }, 'เพิ่มสินค้าสำเร็จ', 201);

  } catch (error) {
    return apiResponse_(false, null, error.message, 400);
  }
}

/**
 * PUT (จำลองผ่าน POST action='update') /products - แก้ไขข้อมูลสินค้าผ่าน REST API
 * @param {Object} requestBody - { apiKey, api, action, productId, data: {...} }
 * @return {ContentService.TextOutput} JSON response
 */
function apiUpdateProduct_(requestBody) {
  try {
    const productId = requestBody.productId;
    const data = requestBody.data;

    validateRequired_(productId, 'รหัสสินค้า');
    if (!data) {
      return apiResponse_(false, null, 'ไม่พบข้อมูลที่ต้องการแก้ไข (data)', 400);
    }

    validateRequired_(data.productName, 'ชื่อสินค้า');
    validateRequired_(data.unit, 'หน่วยนับ');
    validatePositiveNumber_(data.costPrice, 'ราคาทุน');
    validatePositiveNumber_(data.sellPrice, 'ราคาขาย');
    validatePositiveNumber_(data.stock, 'จำนวนสต็อก');
    validatePositiveNumber_(data.minStock, 'สต็อกขั้นต่ำ');

    const rowIndex = findRowIndexById_(SHEET_NAMES.PRODUCTS, 'ProductID', productId);
    if (rowIndex === -1) {
      return apiResponse_(false, null, 'ไม่พบสินค้ารหัสนี้ในระบบ', 404);
    }

    const sheet = getSheet_(SHEET_NAMES.PRODUCTS);
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const createdAtCol = headers.indexOf('CreatedAt') + 1;
    const originalCreatedAt = sheet.getRange(rowIndex, createdAtCol).getValue();

    const rowData = [
      productId, data.productName.trim(), data.category || '-', data.unit.trim(),
      Number(data.costPrice), Number(data.sellPrice), Number(data.stock), Number(data.minStock),
      data.status || 'Active', originalCreatedAt, getCurrentTimestamp_()
    ];

    sheet.getRange(rowIndex, 1, 1, rowData.length).setValues([rowData]);

    writeLog_('API_EXTERNAL', 'UPDATE_PRODUCT_API', 'แก้ไขสินค้าผ่าน API: ' + productId);
    return apiResponse_(true, null, 'แก้ไขข้อมูลสินค้าสำเร็จ', 200);

  } catch (error) {
    return apiResponse_(false, null, error.message, 400);
  }
}

/**
 * DELETE (จำลองผ่าน POST action='delete') /products - ลบสินค้าผ่าน REST API (Soft Delete)
 * @param {Object} requestBody - { apiKey, api, action, productId }
 * @return {ContentService.TextOutput} JSON response
 */
function apiDeleteProduct_(requestBody) {
  try {
    const productId = requestBody.productId;
    validateRequired_(productId, 'รหัสสินค้า');

    const rowIndex = findRowIndexById_(SHEET_NAMES.PRODUCTS, 'ProductID', productId);
    if (rowIndex === -1) {
      return apiResponse_(false, null, 'ไม่พบสินค้ารหัสนี้ในระบบ', 404);
    }

    const sheet = getSheet_(SHEET_NAMES.PRODUCTS);
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const statusCol = headers.indexOf('Status') + 1;
    const updatedAtCol = headers.indexOf('UpdatedAt') + 1;

    sheet.getRange(rowIndex, statusCol).setValue('Inactive');
    sheet.getRange(rowIndex, updatedAtCol).setValue(getCurrentTimestamp_());

    writeLog_('API_EXTERNAL', 'DELETE_PRODUCT_API', 'ลบสินค้าผ่าน API: ' + productId);
    return apiResponse_(true, null, 'ลบสินค้าสำเร็จ', 200);

  } catch (error) {
    return apiResponse_(false, null, error.message, 400);
  }
}

/**
 * ฟังก์ชันทดสอบ API.gs ทั้งหมด (จำลองการเรียก GET/POST โดยตรงในโค้ด ไม่ผ่าน HTTP จริง)
 * รันจาก Apps Script Editor เพื่อตรวจสอบว่า Logic ของ API endpoints ทำงานถูกต้อง
 */
function testApi_() {
  try {
    // ทดสอบ GET Products (จำลอง event object)
    const mockGetProductsEvent = { parameter: { api: 'products', apiKey: getApiSecretKey_() } };
    const getProductsResult = handleApiGet(mockGetProductsEvent);
    Logger.log('ทดสอบ GET /products: ' + getProductsResult.getContent());

    // ทดสอบ GET Customers
    const mockGetCustomersEvent = { parameter: { api: 'customers', apiKey: getApiSecretKey_() } };
    const getCustomersResult = handleApiGet(mockGetCustomersEvent);
    Logger.log('ทดสอบ GET /customers: ' + getCustomersResult.getContent());

    // ทดสอบ GET Orders
    const mockGetOrdersEvent = { parameter: { api: 'orders', apiKey: getApiSecretKey_() } };
    const getOrdersResult = handleApiGet(mockGetOrdersEvent);
    Logger.log('ทดสอบ GET /orders: ' + getOrdersResult.getContent());

    // ทดสอบ API Key ผิด (ควรถูกปฏิเสธ)
    const mockInvalidKeyEvent = { parameter: { api: 'products', apiKey: 'wrong_key' } };
    const invalidKeyResult = handleApiGet(mockInvalidKeyEvent);
    Logger.log('ทดสอบ API Key ผิด (ควรล้มเหลว): ' + invalidKeyResult.getContent());

    // ทดสอบ POST สร้างสินค้าใหม่ผ่าน API
    const mockCreateProductBody = {
      postData: {
        contents: JSON.stringify({
          apiKey: getApiSecretKey_(),
          api: 'products',
          action: 'create',
          data: {
            productName: 'สินค้าทดสอบผ่าน API',
            category: 'ทดสอบ',
            unit: 'ชิ้น',
            costPrice: 40,
            sellPrice: 70,
            stock: 15,
            minStock: 3
          }
        })
      }
    };
    const createProductResult = doPost(mockCreateProductBody);
    Logger.log('ทดสอบ POST /products (create): ' + createProductResult.getContent());

  } catch (error) {
    Logger.log('การทดสอบล้มเหลว: ' + error.message);
  }
}
