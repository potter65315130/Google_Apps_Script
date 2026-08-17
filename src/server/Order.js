/**
 * Order.gs
 * ฟังก์ชันจัดการออเดอร์ (Order Management)
 * ประกอบด้วย:
 * - createOrder: สร้างออเดอร์ใหม่ พร้อมคำนวณราคารวมและตัดสต็อกอัตโนมัติ
 * - getOrderList: ดึงรายการออเดอร์ทั้งหมด (รองรับกรองตามวันที่/สถานะ)
 * - getOrderDetail: ดึงรายละเอียดออเดอร์พร้อมรายการสินค้า
 * - cancelOrder: ยกเลิกออเดอร์ พร้อมคืนสต็อกสินค้า
 */

// ==================== CREATE ORDER ====================

/**
 * สร้างออเดอร์ใหม่ พร้อมรายการสินค้า คำนวณราคารวม และตัดสต็อกอัตโนมัติ
 * ทำงานแบบ "all or nothing": ถ้าสินค้าตัวใดตัวหนึ่งสต็อกไม่พอ จะยกเลิกทั้งออเดอร์ (rollback)
 * @param {string} token - Session token
 * @param {Object} orderData - {
 *   customerId: string,
 *   items: Array<{ productId: string, quantity: number }>,
 *   discountType: string ('none', 'amount', 'percent'),
 *   discountValue: number
 * }
 * @return {Object} buildResponse - data: { orderId, totalAmount }
 */
/**
 * Creates a Pending order. Stock is only checked here; it is committed by an
 * authorized approval, never by the Sales user who creates the order.
 */
function createOrder(token, orderData) {
  const session = requirePermission_(token, 'Orders', 'create');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    assertOrderWorkflowSchema_();
    validateRequired_(orderData.customerId, 'ลูกค้า');
    const customer = sheetToObjects_(SHEET_NAMES.CUSTOMERS)
      .find(c => String(c.CustomerID) === String(orderData.customerId));
    if (!customer) throw new Error('ไม่พบข้อมูลลูกค้า');

    const orderItems = buildOrderItems_(orderData.items);
    const pricing = calculateOrderPricing_(orderItems, orderData);
    const now = getCurrentTimestamp_();
    const orderId = generateNextId_(SHEET_NAMES.ORDERS, 'OrderID', 'O');

    appendObjectRow_(getSheet_(SHEET_NAMES.ORDERS), {
      OrderID: orderId,
      CustomerID: customer.CustomerID,
      CustomerName: customer.CustomerName,
      OrderDate: now,
      Subtotal: pricing.subtotal,
      DiscountType: pricing.discountType,
      DiscountValue: pricing.discountValue,
      DiscountAmount: pricing.discountAmount,
      TotalAmount: pricing.totalAmount,
      Status: 'Pending',
      CreatedBy: session.username,
      UpdatedAt: now,
      ApprovedBy: '',
      ApprovedAt: '',
      StockCommittedAt: ''
    });

    const orderItemsSheet = getSheet_(SHEET_NAMES.ORDER_ITEMS);
    orderItems.forEach(item => appendObjectRow_(orderItemsSheet, {
      OrderItemID: Utilities.getUuid(), OrderID: orderId, ProductID: item.productId,
      ProductName: item.productName, Quantity: item.quantity, Price: item.price, Subtotal: item.subtotal
    }));

    writeRequiredAuditLog_(session.username, 'CREATE_ORDER', {
      entityType: 'Order', entityId: orderId, status: 'Pending', totalAmount: pricing.totalAmount
    });
    return buildResponse_(true, { orderId: orderId, totalAmount: pricing.totalAmount, status: 'Pending' }, 'สร้าง Order รออนุมัติสำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  } finally {
    lock.releaseLock();
  }
}

function createOrderLegacy_(token, orderData) {
  const session = requirePermission_(token, 'Orders', 'create');
  const stockChangesApplied = []; // เก็บประวัติการตัดสต็อกที่ทำไปแล้ว เผื่อต้อง rollback

  try {
    // ---- Validation เบื้องต้น ----
    validateRequired_(orderData.customerId, 'ลูกค้า');
    if (!orderData.items || !Array.isArray(orderData.items) || orderData.items.length === 0) {
      throw new Error('กรุณาเลือกสินค้าอย่างน้อย 1 รายการ');
    }

    // ---- ตรวจสอบลูกค้าว่ามีอยู่จริง ----
    const customers = sheetToObjects_(SHEET_NAMES.CUSTOMERS);
    const customer = customers.find(c => String(c.CustomerID) === String(orderData.customerId));
    if (!customer) {
      throw new Error('ไม่พบข้อมูลลูกค้ารายนี้');
    }

    // ---- ตรวจสอบสินค้าและคำนวณราคารวม ----
    const products = sheetToObjects_(SHEET_NAMES.PRODUCTS);
    const orderItemsDetail = [];
    let subtotal = 0;

    for (const item of orderData.items) {
      validateRequired_(item.productId, 'รหัสสินค้า');
      validatePositiveNumber_(item.quantity, 'จำนวนสินค้า');

      if (Number(item.quantity) <= 0) {
        throw new Error('จำนวนสินค้าต้องมากกว่า 0');
      }

      const product = products.find(p => String(p.ProductID) === String(item.productId));
      if (!product) {
        throw new Error('ไม่พบสินค้ารหัส: ' + item.productId);
      }
      if (String(product.Status).trim() !== 'Active') {
        throw new Error('สินค้า "' + product.ProductName + '" ไม่พร้อมจำหน่าย');
      }
      if (Number(product.Stock) < Number(item.quantity)) {
        throw new Error('สินค้า "' + product.ProductName + '" มีสต็อกไม่เพียงพอ (คงเหลือ ' + product.Stock + ' ' + product.Unit + ')');
      }

      const itemSubtotal = Number(product.SellPrice) * Number(item.quantity);
      subtotal += itemSubtotal;

      orderItemsDetail.push({
        productId: product.ProductID,
        productName: product.ProductName,
        quantity: Number(item.quantity),
        price: Number(product.SellPrice),
        subtotal: itemSubtotal
      });
    }

    // ---- ตัดสต็อกสินค้าทีละรายการ (ถ้าพลาดกลางทางจะ rollback รายการที่ทำไปแล้ว) ----
    try {
      for (const item of orderItemsDetail) {
        adjustProductStock_(item.productId, -item.quantity);
        stockChangesApplied.push({ productId: item.productId, quantity: item.quantity });
      }
    } catch (stockError) {
      // Rollback: คืนสต็อกทุกรายการที่ตัดไปแล้วก่อนหน้านี้
      rollbackStockChanges_(stockChangesApplied);
      throw new Error('ไม่สามารถตัดสต็อกได้: ' + stockError.message);
    }

    // ---- คำนวณส่วนลด ----
    let discountAmount = 0;
    const discountType = orderData.discountType || 'none';
    const discountValue = Number(orderData.discountValue) || 0;

    if (discountType === 'percent') {
      discountAmount = subtotal * (discountValue / 100);
    } else if (discountType === 'amount') {
      discountAmount = discountValue;
    }

    let totalAmount = subtotal - discountAmount;
    if (totalAmount < 0) totalAmount = 0; // ไม่ให้ยอดติดลบ

    // ---- บันทึกออเดอร์หลัก ----
    const newOrderId = generateNextId_(SHEET_NAMES.ORDERS, 'OrderID', 'O');
    const now = getCurrentTimestamp_();
    const ordersSheet = getSheet_(SHEET_NAMES.ORDERS);

    ordersSheet.appendRow([
      newOrderId,
      customer.CustomerID,
      customer.CustomerName,
      now,
      subtotal,
      discountType,
      discountValue,
      discountAmount,
      totalAmount,
      'Pending', // สถานะเริ่มต้นเปลี่ยนเป็น Pending
      session.username,
      now
    ]);

    // ---- บันทึกรายการสินค้าในออเดอร์ (OrderItems) ----
    const orderItemsSheet = getSheet_(SHEET_NAMES.ORDER_ITEMS);
    orderItemsDetail.forEach(item => {
      const orderItemId = Utilities.getUuid();
      orderItemsSheet.appendRow([
        orderItemId,
        newOrderId,
        item.productId,
        item.productName,
        item.quantity,
        item.price,
        item.subtotal
      ]);
    });

    // ---- บันทึกประวัติการเคลื่อนไหวสต็อก (Inventory) ----
    orderItemsDetail.forEach(item => {
      recordInventoryMovement_(item.productId, item.productName, 'OUT', item.quantity, 'ขายสินค้า - ออเดอร์ ' + newOrderId, session.username);
    });

    writeLog_(session.username, 'CREATE_ORDER', 'สร้างออเดอร์ ' + newOrderId + ' ยอดรวม ' + totalAmount + ' บาท');

    return buildResponse_(true, { orderId: newOrderId, totalAmount: totalAmount }, 'สร้างออเดอร์สำเร็จ');

  } catch (error) {
    // ถ้ามีการตัดสต็อกไปแล้วบางส่วนแต่ยังไม่ครบขั้นตอน ให้คืนกลับทั้งหมด (ป้องกันกรณี error หลุดมาจากจุดอื่น)
    if (stockChangesApplied.length > 0) {
      rollbackStockChanges_(stockChangesApplied);
    }
    return buildResponse_(false, null, error.message);
  }
}

/**
 * คืนสต็อกสินค้ากลับ ในกรณีที่การสร้างออเดอร์ล้มเหลวกลางทาง (Rollback)
 * @param {Array<{productId: string, quantity: number}>} changes - รายการสต็อกที่เคยตัดไปแล้ว
 */
function rollbackStockChanges_(changes) {
  changes.forEach(change => {
    try {
      adjustProductStock_(change.productId, change.quantity);
    } catch (e) {
      Logger.log('Rollback ล้มเหลวสำหรับสินค้า ' + change.productId + ': ' + e.message);
    }
  });
}

// ==================== READ ====================

/**
 * ดึงรายการออเดอร์ทั้งหมด รองรับกรองตามช่วงวันที่และสถานะ
 * @param {string} token - Session token
 * @param {Object} filters - { startDate, endDate, status } (ทุกฟิลด์เป็น optional)
 * @return {Object} buildResponse - data: Array ของออเดอร์
 */
function getOrderList(token, filters) {
  try {
    const session = requirePermission_(token, 'Orders', 'view');
    filters = filters || {};

    let orders = sheetToObjects_(SHEET_NAMES.ORDERS);
    orders = filterOrdersForSession_(orders, session);

    if (filters.status) {
      orders = orders.filter(o => String(o.Status) === String(filters.status));
    }

    if (filters.startDate) {
      const startDate = new Date(filters.startDate);
      startDate.setHours(0, 0, 0, 0);
      orders = orders.filter(o => new Date(o.OrderDate) >= startDate);
    }

    if (filters.endDate) {
      const endDate = new Date(filters.endDate);
      endDate.setHours(23, 59, 59, 999);
      orders = orders.filter(o => new Date(o.OrderDate) <= endDate);
    }

    // เรียงจากใหม่ไปเก่า
    orders.sort((a, b) => new Date(b.OrderDate) - new Date(a.OrderDate));

    return buildResponse_(true, orders, 'ดึงรายการออเดอร์สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

/**
 * ดึงรายละเอียดออเดอร์ 1 รายการ พร้อมรายการสินค้าทั้งหมด
 * @param {string} token - Session token
 * @param {string} orderId - รหัสออเดอร์ที่ต้องการ
 * @return {Object} buildResponse - data: { order: {...}, items: [...] }
 */
function getOrderDetail(token, orderId) {
  try {
    const session = requirePermission_(token, 'Orders', 'view');
    validateRequired_(orderId, 'รหัสออเดอร์');

    const orders = sheetToObjects_(SHEET_NAMES.ORDERS);
    const order = orders.find(o => String(o.OrderID) === String(orderId));
    if (!order) {
      return buildResponse_(false, null, 'ไม่พบออเดอร์รหัสนี้');
    }
    assertOrderDataAccess_(session, order, 'view');

    const allItems = sheetToObjects_(SHEET_NAMES.ORDER_ITEMS);
    const items = allItems.filter(item => String(item.OrderID) === String(orderId));

    return buildResponse_(true, { order: order, items: items }, 'ดึงรายละเอียดออเดอร์สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== CANCEL ORDER ====================

/**
 * ยกเลิกออเดอร์ที่มีอยู่แล้ว พร้อมคืนสต็อกสินค้าทุกรายการกลับเข้าคลัง
 * เฉพาะ Admin เท่านั้นที่ยกเลิกได้ (ป้องกันพนักงานยกเลิกออเดอร์โดยพลการ)
 * @param {string} token - Session token (ต้องเป็น Admin)
 * @param {string} orderId - รหัสออเดอร์ที่ต้องการยกเลิก
 * @return {Object} buildResponse
 */
/** Edits the commercial header of a Pending Order; line-item changes require a replacement order. */
function updateOrder(token, orderId, orderData) {
  const session = requirePermission_(token, 'Orders', 'edit');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    assertOrderWorkflowSchema_();
    const order = getOrderById_(orderId);
    assertOrderDataAccess_(session, order, 'edit');
    if (String(order.Status).trim() !== 'Pending') throw new Error('แก้ไขได้เฉพาะ Order สถานะ Pending');
    if (orderData.items) throw new Error('ไม่สามารถแก้ไขรายการสินค้าใน Order เดิมได้ กรุณายกเลิกและสร้าง Order ใหม่');

    const customerId = orderData.customerId || order.CustomerID;
    const customer = sheetToObjects_(SHEET_NAMES.CUSTOMERS)
      .find(item => String(item.CustomerID) === String(customerId));
    if (!customer) throw new Error('ไม่พบข้อมูลลูกค้า');
    const items = sheetToObjects_(SHEET_NAMES.ORDER_ITEMS)
      .filter(item => String(item.OrderID) === String(orderId))
      .map(item => ({ productId: item.ProductID, productName: item.ProductName, quantity: Number(item.Quantity), price: Number(item.Price), subtotal: Number(item.Subtotal) }));
    const pricing = calculateOrderPricing_(items, Object.assign({}, order, orderData));
    updateOrderRecord_(orderId, {
      CustomerID: customer.CustomerID, CustomerName: customer.CustomerName,
      Subtotal: pricing.subtotal, DiscountType: pricing.discountType, DiscountValue: pricing.discountValue,
      DiscountAmount: pricing.discountAmount, TotalAmount: pricing.totalAmount, UpdatedAt: getCurrentTimestamp_()
    });
    writeRequiredAuditLog_(session.username, 'EDIT_ORDER', { entityType: 'Order', entityId: orderId, status: 'Pending' });
    return buildResponse_(true, null, 'แก้ไข Order สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  } finally {
    lock.releaseLock();
  }
}

function cancelOrder(token, orderId) {
  const session = requirePermission_(token, 'Orders', 'cancel');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    assertOrderWorkflowSchema_();
    const order = getOrderById_(orderId);
    assertOrderDataAccess_(session, order, 'cancel');
    const status = String(order.Status).trim();
    if (!['Pending', 'Confirmed'].includes(status)) throw new Error('Order สถานะนี้ไม่สามารถยกเลิกได้');

    if (isOrderStockCommitted_(order)) reverseOrderStock_(order, session.username);
    updateOrderRecord_(orderId, { Status: 'Cancelled', UpdatedAt: getCurrentTimestamp_() });
    writeRequiredAuditLog_(session.username, 'CANCEL_ORDER', {
      entityType: 'Order', entityId: orderId, previousStatus: status, stockReversed: isOrderStockCommitted_(order)
    });
    return buildResponse_(true, null, 'ยกเลิก Order สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  } finally {
    lock.releaseLock();
  }
}

function cancelOrderLegacy_(token, orderId) {
  try {
    const session = requirePermission_(token, 'Orders', 'cancel');
    validateRequired_(orderId, 'รหัสออเดอร์');

    const rowIndex = findRowIndexById_(SHEET_NAMES.ORDERS, 'OrderID', orderId);
    if (rowIndex === -1) {
      throw new Error('ไม่พบออเดอร์รหัสนี้ในระบบ');
    }

    const ordersSheet = getSheet_(SHEET_NAMES.ORDERS);
    const headers = ordersSheet.getRange(1, 1, 1, ordersSheet.getLastColumn()).getValues()[0];
    const statusCol = headers.indexOf('Status') + 1;
    const createdByCol = headers.indexOf('CreatedBy') + 1; // สมมติว่าเก็บชื่อคนสร้าง
    const currentStatus = ordersSheet.getRange(rowIndex, statusCol).getValue();
    const createdBy = ordersSheet.getRange(rowIndex, createdByCol).getValue();

    // Sales สามารถยกเลิกได้เฉพาะออเดอร์ของตัวเอง
    if (session.role === 'Sales' && String(createdBy).trim() !== String(session.username).trim()) {
      throw new Error('พนักงานขายสามารถยกเลิกได้เฉพาะออเดอร์ของตัวเองเท่านั้น');
    }

    if (String(currentStatus).trim() === 'Cancelled') {
      throw new Error('ออเดอร์นี้ถูกยกเลิกไปแล้ว');
    }

    // ---- คืนสต็อกสินค้าทุกรายการในออเดอร์นี้ ----
    const allItems = sheetToObjects_(SHEET_NAMES.ORDER_ITEMS);
    const orderItems = allItems.filter(item => String(item.OrderID) === String(orderId));

    orderItems.forEach(item => {
      adjustProductStock_(item.ProductID, Number(item.Quantity));
      recordInventoryMovement_(item.ProductID, item.ProductName, 'IN', Number(item.Quantity), 'ยกเลิกออเดอร์ ' + orderId, session.username);
    });

    // ---- เปลี่ยนสถานะออเดอร์เป็น Cancelled ----
    ordersSheet.getRange(rowIndex, statusCol).setValue('Cancelled');

    writeLog_(session.username, 'CANCEL_ORDER', 'ยกเลิกออเดอร์: ' + orderId);
    return buildResponse_(true, null, 'ยกเลิกออเดอร์สำเร็จ คืนสต็อกสินค้าเรียบร้อย');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== UPDATE STATUS ====================

/**
 * อัปเดตสถานะออเดอร์ (Pending -> Confirmed -> Completed หรือ Cancelled)
 * @param {string} token - Session token
 * @param {string} orderId - รหัสออเดอร์
 * @param {string} newStatus - สถานะใหม่
 * @return {Object} buildResponse
 */
function updateOrderStatus(token, orderId, newStatus) {
  if (String(newStatus).trim() === 'Cancelled') return cancelOrder(token, orderId);

  const session = requirePermission_(token, 'Orders', 'approve');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    assertOrderWorkflowSchema_();
    const order = getOrderById_(orderId);
    const currentStatus = String(order.Status).trim();
    const targetStatus = String(newStatus).trim();
    const transitions = { Pending: 'Confirmed', Confirmed: 'Completed' };

    if (transitions[currentStatus] !== targetStatus) {
      throw new Error('การเปลี่ยนสถานะ Order ไม่ถูกต้อง');
    }

    if (targetStatus === 'Confirmed' && !isOrderStockCommitted_(order)) {
      commitOrderStock_(order, session.username);
    }
    updateOrderRecord_(orderId, {
      Status: targetStatus,
      UpdatedAt: getCurrentTimestamp_(),
      ApprovedBy: targetStatus === 'Confirmed' ? session.username : order.ApprovedBy,
      ApprovedAt: targetStatus === 'Confirmed' ? getCurrentTimestamp_() : order.ApprovedAt
    });
    writeRequiredAuditLog_(session.username, 'APPROVE_ORDER', {
      entityType: 'Order', entityId: orderId, previousStatus: currentStatus, newStatus: targetStatus
    });
    return buildResponse_(true, null, 'อัปเดตสถานะ Order สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  } finally {
    lock.releaseLock();
  }
}

function updateOrderStatusLegacy_(token, orderId, newStatus) {
  try {
    // ใช้ requireLogin ไปก่อน แล้วเช็ค permission ตาม status ด้านล่าง
    const session = requireLogin_(token);
    validateRequired_(orderId, 'รหัสออเดอร์');
    validateRequired_(newStatus, 'สถานะใหม่');

    const validStatuses = ['Pending', 'Confirmed', 'Completed', 'Cancelled'];
    if (!validStatuses.includes(newStatus)) {
      throw new Error('สถานะไม่ถูกต้อง');
    }

    const rowIndex = findRowIndexById_(SHEET_NAMES.ORDERS, 'OrderID', orderId);
    if (rowIndex === -1) {
      throw new Error('ไม่พบออเดอร์รหัสนี้ในระบบ');
    }

    const ordersSheet = getSheet_(SHEET_NAMES.ORDERS);
    const headers = ordersSheet.getRange(1, 1, 1, ordersSheet.getLastColumn()).getValues()[0];
    const statusCol = headers.indexOf('Status') + 1;
    const currentStatus = String(ordersSheet.getRange(rowIndex, statusCol).getValue()).trim();

    if (currentStatus === newStatus) {
      return buildResponse_(true, null, 'อัปเดตสถานะออเดอร์เรียบร้อย'); // ไม่มีการเปลี่ยนแปลง
    }

    if (currentStatus === 'Cancelled') {
      throw new Error('ไม่สามารถเปลี่ยนสถานะออเดอร์ที่ถูกยกเลิกไปแล้วได้');
    }

    // ถ้าสถานะใหม่คือ Cancelled ให้เรียกใช้ cancelOrder (ซึ่งเช็คสิทธิ์ cancel อยู่แล้ว)
    if (newStatus === 'Cancelled') {
      return cancelOrder(token, orderId);
    }

    // สถานะอื่นๆ (Confirmed, Completed) ถือว่าเป็นการ Approve/Update สถานะ 
    // ซึ่ง Manager/Admin ควรมีสิทธิ์ (approve)
    requirePermission_(token, 'Orders', 'approve');

    // อัปเดตสถานะ (กรณีอื่นๆ ที่ไม่ใช่ Cancelled เช่น Pending -> Confirmed -> Completed)
    // สต็อกถูกหักไปตั้งแต่ตอนสร้างออเดอร์ (Pending) แล้ว จึงไม่ต้องหักอีก
    ordersSheet.getRange(rowIndex, statusCol).setValue(newStatus);

    writeLog_(session.username, 'UPDATE_ORDER_STATUS', 'เปลี่ยนสถานะออเดอร์ ' + orderId + ' เป็น ' + newStatus);
    return buildResponse_(true, null, 'อัปเดตสถานะออเดอร์สำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

function buildOrderItems_(items) {
  if (!Array.isArray(items) || items.length === 0) throw new Error('ต้องมีสินค้าอย่างน้อย 1 รายการ');
  const productsById = {};
  sheetToObjects_(SHEET_NAMES.PRODUCTS).forEach(product => { productsById[String(product.ProductID)] = product; });
  const requested = {};
  items.forEach(item => {
    validateRequired_(item.productId, 'รหัสสินค้า');
    validatePositiveNumber_(item.quantity, 'จำนวนสินค้า');
    const key = String(item.productId);
    requested[key] = (requested[key] || 0) + Number(item.quantity);
  });

  return Object.keys(requested).map(productId => {
    const product = productsById[productId];
    if (!product || String(product.Status).trim() !== 'Active') throw new Error('สินค้าไม่พร้อมจำหน่าย: ' + productId);
    if (Number(product.Stock) < requested[productId]) throw new Error('สินค้าในคลังไม่เพียงพอ: ' + product.ProductName);
    return {
      productId: product.ProductID,
      productName: product.ProductName,
      quantity: requested[productId],
      price: Number(product.SellPrice),
      subtotal: Number(product.SellPrice) * requested[productId]
    };
  });
}

function calculateOrderPricing_(items, orderData) {
  const subtotal = items.reduce((sum, item) => sum + item.subtotal, 0);
  const discountType = ['none', 'amount', 'percent'].includes(String(orderData.discountType || 'none'))
    ? String(orderData.discountType || 'none') : 'none';
  const discountValue = Number(orderData.discountValue || 0);
  if (discountValue < 0 || (discountType === 'percent' && discountValue > 100)) throw new Error('ส่วนลดไม่ถูกต้อง');
  const discountAmount = discountType === 'percent' ? subtotal * (discountValue / 100)
    : discountType === 'amount' ? discountValue : 0;
  if (discountAmount > subtotal) throw new Error('ส่วนลดมากกว่ายอดสินค้า');
  return { subtotal: subtotal, discountType: discountType, discountValue: discountValue, discountAmount: discountAmount, totalAmount: subtotal - discountAmount };
}

function assertOrderWorkflowSchema_() {
  const headers = getSheet_(SHEET_NAMES.ORDERS).getDataRange().getValues()[0];
  ['ApprovedBy', 'ApprovedAt', 'StockCommittedAt'].forEach(header => {
    if (!headers.includes(header)) throw new Error('ยังไม่ได้ migrate Order workflow schema');
  });
}

function getOrderById_(orderId) {
  validateRequired_(orderId, 'รหัส Order');
  const order = sheetToObjects_(SHEET_NAMES.ORDERS).find(o => String(o.OrderID) === String(orderId));
  if (!order) throw new Error('ไม่พบ Order');
  return order;
}

function assertOrderDataAccess_(session, order, action) {
  if (String(session.role) === 'Sales') {
    if (String(order.CreatedBy).trim() !== String(session.username).trim()) throw new Error('Sales ทำรายการได้เฉพาะ Order ของตนเอง');
    if (action === 'edit' || action === 'cancel') {
      if (String(order.Status).trim() !== 'Pending') throw new Error('Sales แก้ไขหรือยกเลิกได้เฉพาะ Order สถานะ Pending');
    }
  }
}

function filterOrdersForSession_(orders, session) {
  return String(session.role) === 'Sales'
    ? orders.filter(order => String(order.CreatedBy).trim() === String(session.username).trim())
    : orders;
}

function isOrderStockCommitted_(order) {
  return Boolean(String(order.StockCommittedAt || '').trim());
}

function commitOrderStock_(order, username) {
  const items = sheetToObjects_(SHEET_NAMES.ORDER_ITEMS).filter(item => String(item.OrderID) === String(order.OrderID));
  const products = {};
  sheetToObjects_(SHEET_NAMES.PRODUCTS).forEach(product => { products[String(product.ProductID)] = product; });
  items.forEach(item => {
    const product = products[String(item.ProductID)];
    if (!product || String(product.Status).trim() !== 'Active' || Number(product.Stock) < Number(item.Quantity)) {
      throw new Error('สต็อกไม่เพียงพอสำหรับอนุมัติ Order');
    }
  });
  items.forEach(item => {
    adjustProductStock_(item.ProductID, -Number(item.Quantity));
    recordInventoryMovement_(item.ProductID, item.ProductName, 'OUT', Number(item.Quantity), 'อนุมัติ Order ' + order.OrderID, username);
  });
  updateOrderRecord_(order.OrderID, { StockCommittedAt: getCurrentTimestamp_() });
}

function reverseOrderStock_(order, username) {
  const items = sheetToObjects_(SHEET_NAMES.ORDER_ITEMS).filter(item => String(item.OrderID) === String(order.OrderID));
  items.forEach(item => {
    adjustProductStock_(item.ProductID, Number(item.Quantity));
    recordInventoryMovement_(item.ProductID, item.ProductName, 'IN', Number(item.Quantity), 'ยกเลิก Order ' + order.OrderID, username);
  });
}

function updateOrderRecord_(orderId, values) {
  const sheet = getSheet_(SHEET_NAMES.ORDERS);
  const headers = sheet.getDataRange().getValues()[0];
  const rowIndex = findRowIndexById_(SHEET_NAMES.ORDERS, 'OrderID', orderId);
  if (rowIndex === -1) throw new Error('ไม่พบ Order');
  Object.keys(values).forEach(key => {
    const column = headers.indexOf(key) + 1;
    if (column > 0) sheet.getRange(rowIndex, column).setValue(values[key]);
  });
}

function appendObjectRow_(sheet, values) {
  const headers = sheet.getDataRange().getValues()[0];
  sheet.appendRow(headers.map(header => Object.prototype.hasOwnProperty.call(values, header) ? values[header] : ''));
}

function migrateOrdersRbacSchema(token) {
  try {
    const session = requirePermission_(token, 'Settings', 'manage');
    const sheet = getSheet_(SHEET_NAMES.ORDERS);
    let headers = sheet.getDataRange().getValues()[0];
    ['ApprovedBy', 'ApprovedAt', 'StockCommittedAt'].forEach(header => {
      if (!headers.includes(header)) {
        sheet.getRange(1, headers.length + 1).setValue(header);
        headers.push(header);
      }
    });

    // Legacy non-cancelled orders were already stock-committed by the prior workflow.
    const statusColumn = headers.indexOf('Status') + 1;
    const committedColumn = headers.indexOf('StockCommittedAt') + 1;
    const dateColumn = headers.indexOf('OrderDate') + 1;
    for (let row = 2; row <= sheet.getLastRow(); row++) {
      const status = String(sheet.getRange(row, statusColumn).getValue()).trim();
      const committed = sheet.getRange(row, committedColumn).getValue();
      if (!committed && status !== 'Cancelled') sheet.getRange(row, committedColumn).setValue(sheet.getRange(row, dateColumn).getValue() || getCurrentTimestamp_());
    }
    writeRequiredAuditLog_(session.username, 'MIGRATE_ORDER_WORKFLOW', { schema: 'v2' });
    return buildResponse_(true, null, 'อัปเดต Order workflow schema สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== HELPER: ORDER SUMMARY FOR UI ====================

/**
 * ดึงข้อมูลสินค้าและลูกค้าที่จำเป็นสำหรับหน้าสร้างออเดอร์ (ใช้ครั้งเดียวตอนเปิดหน้า)
 * รวมการเรียก 2 ฟังก์ชันไว้ในครั้งเดียวเพื่อลดจำนวน round-trip ไปยัง Server
 * @param {string} token - Session token
 * @return {Object} buildResponse - data: { products: [...], customers: [...] }
 */
function getOrderFormData(token) {
  try {
    requirePermission_(token, 'Orders', 'create');

    const products = sheetToObjects_(SHEET_NAMES.PRODUCTS)
      .filter(p => String(p.Status).trim() === 'Active' && Number(p.Stock) > 0)
      .sort((a, b) => String(a.ProductName).localeCompare(String(b.ProductName), 'th'));

    const customers = sheetToObjects_(SHEET_NAMES.CUSTOMERS)
      .sort((a, b) => String(a.CustomerName).localeCompare(String(b.CustomerName), 'th'));

    return buildResponse_(true, { products: products, customers: customers }, 'ดึงข้อมูลฟอร์มออเดอร์สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== TEST FUNCTION ====================

/**
 * ฟังก์ชันทดสอบ Order.gs ทั้งหมด (Create Product -> Create Order -> Cancel Order -> ตรวจสอบสต็อก)
 * รันจาก Apps Script Editor เพื่อตรวจสอบว่าระบบออเดอร์และการตัดสต็อกทำงานถูกต้อง
 */
function testOrder_() {
  try {
    const loginResult = loginUser('admin', 'admin123');
    if (!loginResult.success) {
      Logger.log('Login ล้มเหลว: ' + loginResult.message);
      return;
    }
    const token = loginResult.data.token;

    // สร้างสินค้าทดสอบ
    const productResult = createProduct(token, {
      productName: 'สินค้าทดสอบออเดอร์',
      category: 'ทดสอบ',
      unit: 'ชิ้น',
      costPrice: 50,
      sellPrice: 100,
      stock: 20,
      minStock: 5
    });
    if (!productResult.success) {
      Logger.log('สร้างสินค้าทดสอบล้มเหลว: ' + productResult.message);
      return;
    }
    const testProductId = productResult.data.productId;
    Logger.log('สร้างสินค้าทดสอบสำเร็จ: ' + testProductId + ' (สต็อกเริ่มต้น 20)');

    // สร้างลูกค้าทดสอบ
    const customerResult = createCustomer(token, { customerName: 'ลูกค้าทดสอบออเดอร์' });
    if (!customerResult.success) {
      Logger.log('สร้างลูกค้าทดสอบล้มเหลว: ' + customerResult.message);
      return;
    }
    const testCustomerId = customerResult.data.customerId;

    // ทดสอบสร้างออเดอร์ (ซื้อ 5 ชิ้น)
    const orderResult = createOrder(token, {
      customerId: testCustomerId,
      items: [{ productId: testProductId, quantity: 5 }]
    });
    Logger.log('ผลการสร้างออเดอร์: ' + JSON.stringify(orderResult));

    if (!orderResult.success) return;
    const testOrderId = orderResult.data.orderId;

    // ตรวจสอบสต็อกหลังสร้างออเดอร์ (ควรเหลือ 15)
    const productAfterOrder = getProductById(token, testProductId);
    Logger.log('สต็อกหลังสร้างออเดอร์ (ควรเป็น 15): ' + productAfterOrder.data.Stock);

    // ทดสอบดึงรายละเอียดออเดอร์
    const detailResult = getOrderDetail(token, testOrderId);
    Logger.log('รายละเอียดออเดอร์: ' + JSON.stringify(detailResult));

    // ทดสอบยกเลิกออเดอร์
    const cancelResult = cancelOrder(token, testOrderId);
    Logger.log('ผลการยกเลิกออเดอร์: ' + JSON.stringify(cancelResult));

    // ตรวจสอบสต็อกหลังยกเลิก (ควรกลับเป็น 20)
    const productAfterCancel = getProductById(token, testProductId);
    Logger.log('สต็อกหลังยกเลิกออเดอร์ (ควรเป็น 20): ' + productAfterCancel.data.Stock);

    // ล้างข้อมูลทดสอบ
    deleteProduct(token, testProductId);
    Logger.log('ลบสินค้าทดสอบเรียบร้อย');

  } catch (error) {
    Logger.log('การทดสอบล้มเหลว: ' + error.message);
  }
}

// ==================== MIGRATION ====================

/**
 * Migration Script สำหรับเพิ่มคอลัมน์ระบบส่วนลดให้ Orders (Phase 5)
 * แทรกคอลัมน์ Subtotal, DiscountType, DiscountValue, DiscountAmount ก่อน TotalAmount
 */
function migrateOrdersPhase5_() {
  try {
    const sheet = getSheet_(SHEET_NAMES.ORDERS);
    let headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];

    if (headers.includes('DiscountAmount')) {
      Logger.log('มีคอลัมน์ระบบส่วนลดอยู่แล้ว ไม่ต้องทำอะไรเพิ่ม');
      return;
    }

    // หาตำแหน่งคอลัมน์ TotalAmount เดิม (ปกติน่าจะเป็นคอลัมน์ที่ 5)
    const totalAmountColIndex = headers.indexOf('TotalAmount') + 1; // 1-based index
    if (totalAmountColIndex <= 0) {
      throw new Error("ไม่พบคอลัมน์ TotalAmount ในชีต Orders");
    }

    // Insert 4 columns before TotalAmount: Subtotal, DiscountType, DiscountValue, DiscountAmount
    sheet.insertColumnsBefore(totalAmountColIndex, 4);

    // ตั้งชื่อ Header ใหม่
    sheet.getRange(1, totalAmountColIndex).setValue('Subtotal');
    sheet.getRange(1, totalAmountColIndex + 1).setValue('DiscountType');
    sheet.getRange(1, totalAmountColIndex + 2).setValue('DiscountValue');
    sheet.getRange(1, totalAmountColIndex + 3).setValue('DiscountAmount');

    const lastRow = sheet.getLastRow();

    // อัปเดตข้อมูลออเดอร์เก่า
    // ให้ Subtotal = TotalAmount เดิม (เพราะออเดอร์เก่าไม่มีส่วนลด)
    // DiscountType = 'none', DiscountValue = 0, DiscountAmount = 0
    if (lastRow > 1) {
      // ดึง TotalAmount เดิมมา (ตอนนี้อยู่ตำแหน่ง totalAmountColIndex + 4)
      const oldTotalAmountValues = sheet.getRange(2, totalAmountColIndex + 4, lastRow - 1, 1).getValues();

      const newValues = oldTotalAmountValues.map(row => {
        const total = row[0];
        return [total, 'none', 0, 0];
      });

      sheet.getRange(2, totalAmountColIndex, lastRow - 1, 4).setValues(newValues);
    }

    Logger.log('Migration Orders Phase 5 สำเร็จ: เพิ่มคอลัมน์ระบบส่วนลดแล้ว');
  } catch (error) {
    Logger.log('Migration ล้มเหลว: ' + error.message);
  }
}
