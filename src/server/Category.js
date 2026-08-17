/**
 * Category.gs
 * ฟังก์ชัน CRUD (Create, Read, Update, Delete) สำหรับจัดการหมวดหมู่สินค้า
 */

// ==================== READ ====================

function getCategoryList(token, keyword) {
  try {
    requirePermission_(token, 'Categories', 'view');

    let categories = sheetToObjects_(SHEET_NAMES.CATEGORIES);

    if (keyword && String(keyword).trim() !== '') {
      const kw = String(keyword).trim().toLowerCase();
      categories = categories.filter(c =>
        String(c.CategoryName).toLowerCase().includes(kw) ||
        String(c.CategoryID).toLowerCase().includes(kw)
      );
    }

    categories.sort((a, b) => String(a.CategoryName).localeCompare(String(b.CategoryName), 'th'));

    return buildResponse_(true, categories, 'ดึงรายการหมวดหมู่สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== CREATE ====================

function createCategory(token, categoryData) {
  try {
    const session = requirePermission_(token, 'Categories', 'create');

    validateRequired_(categoryData.categoryName, 'ชื่อหมวดหมู่');

    const categories = sheetToObjects_(SHEET_NAMES.CATEGORIES);
    const existing = categories.find(c => String(c.CategoryName).trim().toLowerCase() === String(categoryData.categoryName).trim().toLowerCase());
    if (existing) {
      throw new Error('ชื่อหมวดหมู่นี้มีอยู่ในระบบแล้ว');
    }

    const newCategoryId = generateNextId_(SHEET_NAMES.CATEGORIES, 'CategoryID', 'CAT');
    const sheet = getSheet_(SHEET_NAMES.CATEGORIES);
    const now = getCurrentTimestamp_();

    sheet.appendRow([
      newCategoryId,
      categoryData.categoryName.trim(),
      categoryData.description ? categoryData.description.trim() : '',
      now,
      now
    ]);

    writeLog_(session.username, 'CREATE_CATEGORY', 'เพิ่มหมวดหมู่: ' + categoryData.categoryName);
    return buildResponse_(true, { categoryId: newCategoryId }, 'เพิ่มหมวดหมู่สำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== UPDATE ====================

function updateCategory(token, categoryId, categoryData) {
  try {
    const session = requirePermission_(token, 'Categories', 'edit');

    validateRequired_(categoryId, 'รหัสหมวดหมู่');
    validateRequired_(categoryData.categoryName, 'ชื่อหมวดหมู่');

    const categories = sheetToObjects_(SHEET_NAMES.CATEGORIES);

    // Check for duplicate name
    const existing = categories.find(c =>
      String(c.CategoryName).trim().toLowerCase() === String(categoryData.categoryName).trim().toLowerCase() &&
      String(c.CategoryID) !== String(categoryId)
    );
    if (existing) {
      throw new Error('ชื่อหมวดหมู่นี้ถูกใช้งานแล้ว');
    }

    const rowIndex = findRowIndexById_(SHEET_NAMES.CATEGORIES, 'CategoryID', categoryId);
    if (rowIndex === -1) {
      throw new Error('ไม่พบหมวดหมู่นี้ในระบบ');
    }

    const sheet = getSheet_(SHEET_NAMES.CATEGORIES);
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const oldCategoryName = String(sheet.getRange(rowIndex, headers.indexOf('CategoryName') + 1).getValue()).trim();
    const newCategoryName = categoryData.categoryName.trim();

    const rowData = [
      categoryId,
      newCategoryName,
      categoryData.description ? categoryData.description.trim() : '',
      sheet.getRange(rowIndex, headers.indexOf('CreatedAt') + 1).getValue(),
      getCurrentTimestamp_()
    ];

    sheet.getRange(rowIndex, 1, 1, rowData.length).setValues([rowData]);

    // Update Products that use this category
    if (oldCategoryName !== newCategoryName) {
      const productSheet = getSheet_(SHEET_NAMES.PRODUCTS);
      const productDataRange = productSheet.getDataRange().getValues();
      const pHeaders = productDataRange[0];
      const pCategoryColIndex = pHeaders.indexOf('Category');

      let updatedCount = 0;
      for (let i = 1; i < productDataRange.length; i++) {
        if (String(productDataRange[i][pCategoryColIndex]).trim() === oldCategoryName) {
          productSheet.getRange(i + 1, pCategoryColIndex + 1).setValue(newCategoryName);
          updatedCount++;
        }
      }
      Logger.log(`Updated ${updatedCount} products to new category name.`);
    }

    writeLog_(session.username, 'UPDATE_CATEGORY', 'แก้ไขหมวดหมู่: ' + newCategoryName + ' (' + categoryId + ')');
    return buildResponse_(true, null, 'แก้ไขหมวดหมู่สำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== DELETE ====================

function deleteCategory(token, categoryId) {
  try {
    const session = requirePermission_(token, 'Categories', 'delete');
    validateRequired_(categoryId, 'รหัสหมวดหมู่');

    const rowIndex = findRowIndexById_(SHEET_NAMES.CATEGORIES, 'CategoryID', categoryId);
    if (rowIndex === -1) {
      throw new Error('ไม่พบหมวดหมู่นี้ในระบบ');
    }

    const sheet = getSheet_(SHEET_NAMES.CATEGORIES);
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const categoryName = String(sheet.getRange(rowIndex, headers.indexOf('CategoryName') + 1).getValue()).trim();

    // Check if any product is using this category
    const products = sheetToObjects_(SHEET_NAMES.PRODUCTS);
    const hasProducts = products.some(p => String(p.Category).trim() === categoryName);

    if (hasProducts) {
      throw new Error('ไม่สามารถลบหมวดหมู่นี้ได้ เนื่องจากมีสินค้าใช้งานอยู่');
    }

    sheet.deleteRow(rowIndex);

    writeLog_(session.username, 'DELETE_CATEGORY', 'ลบหมวดหมู่: ' + categoryName);
    return buildResponse_(true, null, 'ลบหมวดหมู่สำเร็จ');

  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== MIGRATION ====================

function migrateCategories_() {
  try {
    const pSheet = getSheet_(SHEET_NAMES.PRODUCTS);
    const pData = pSheet.getDataRange().getValues();
    const pHeaders = pData[0];
    const categoryCol = pHeaders.indexOf('Category');

    if (categoryCol === -1) throw new Error('ไม่พบคอลัมน์ Category ใน Products');

    // Gather unique category names
    const uniqueCategories = new Set();
    for (let i = 1; i < pData.length; i++) {
      const c = String(pData[i][categoryCol]).trim();
      if (c && c !== '-') {
        uniqueCategories.add(c);
      }
    }

    // Try to get or create Categories sheet
    let cSheet;
    try {
      cSheet = getSheet_(SHEET_NAMES.CATEGORIES);
    } catch (e) {
      const ss = getSpreadsheet_();
      cSheet = ss.insertSheet(SHEET_NAMES.CATEGORIES);
      cSheet.appendRow(['CategoryID', 'CategoryName', 'Description', 'CreatedAt', 'UpdatedAt']);
    }

    const existingCategories = sheetToObjects_(SHEET_NAMES.CATEGORIES).map(c => String(c.CategoryName).trim().toLowerCase());

    const now = getCurrentTimestamp_();
    let count = 0;
    uniqueCategories.forEach(cat => {
      if (!existingCategories.includes(cat.toLowerCase())) {
        const newId = generateNextId_(SHEET_NAMES.CATEGORIES, 'CategoryID', 'CAT');
        cSheet.appendRow([newId, cat, '', now, now]);
        count++;
      }
    });

    Logger.log('Migration Categories สำเร็จ: เพิ่มไป ' + count + ' หมวดหมู่');
  } catch (error) {
    Logger.log('Migration ล้มเหลว: ' + error.message);
  }
}
