/**
 * Auth.gs
 * ระบบยืนยันตัวตน (Authentication) ประกอบด้วย:
 * - Login / Logout
 * - การจัดการ Session ด้วย CacheService
 * - การตรวจสอบสิทธิ์ตาม Role และ Permission Matrix
 */

// ==================== CONFIGURATION ====================

const SESSION_DURATION_SECONDS = 21600;
const SESSION_CACHE_PREFIX = 'SESSION_';
const VALID_SYSTEM_ROLES = ['Admin', 'Manager', 'Sales', 'Stock', 'Viewer'];
const PERMISSION_COLUMNS = {
  view: 'CanView',
  create: 'CanCreate',
  edit: 'CanEdit',
  delete: 'CanDelete',
  approve: 'CanApprove',
  cancel: 'CanCancel',
  export: 'CanExport',
  stockIn: 'CanStockIn',
  stockOut: 'CanStockOut',
  adjustment: 'CanAdjustment',
  manage: 'CanManage',
  resetPassword: 'CanResetPassword',
  changeRole: 'CanChangeRole',
  activate: 'CanActivate',
  deactivate: 'CanDeactivate',
  enable: 'CanEnable',
  disable: 'CanDisable'
};

// ==================== PASSWORD HASHING ====================

function generateSalt_() {
  const uuid = Utilities.getUuid();
  return uuid.replace(/-/g, '').substring(0, 16);
}

function hashPassword_(password, salt) {
  const saltedPassword = String(password) + String(salt);
  const rawHash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, saltedPassword, Utilities.Charset.UTF_8);
  return rawHash.map(function (byte) {
    return ('0' + ((byte < 0 ? byte + 256 : byte).toString(16))).slice(-2);
  }).join('');
}

// ==================== LOGIN & LOGOUT ====================

function loginUser(username, password) {
  try {
    validateRequired_(username, 'ชื่อผู้ใช้');
    validateRequired_(password, 'รหัสผ่าน');

    const users = sheetToObjects_(SHEET_NAMES.USERS);
    const user = users.find(u => String(u.Username).trim() === String(username).trim());

    if (!user) {
      writeLog_(username, 'LOGIN_FAILED', 'ไม่พบชื่อผู้ใช้นี้');
      return buildResponse_(false, null, 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
    }

    if (String(user.Status).trim() !== 'Active') {
      writeLog_(username, 'LOGIN_FAILED', 'บัญชีถูกระงับการใช้งาน');
      return buildResponse_(false, null, 'บัญชีนี้ถูกระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบ');
    }

    const userSalt = user.Salt || ''; // รองรับ legacy ถ้ายังไม่มี salt
    if (String(user.Password) !== hashPassword_(String(password), userSalt) && String(user.Password) !== hashPassword_(String(password), '')) {
      writeLog_(username, 'LOGIN_FAILED', 'รหัสผ่านไม่ถูกต้อง');
      return buildResponse_(false, null, 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
    }

    // สร้าง Session Token
    const token = createSessionToken_();

    // โหลด Permissions สำหรับ Role นี้เก็บไว้ใน Session
    let permissions = getRolePermissions_(user.Role);

    const sessionData = {
      userId: user.UserID,
      username: user.Username,
      fullName: user.FullName,
      role: user.Role,
      permissions: permissions
    };

    const cache = CacheService.getScriptCache();
    cache.put(SESSION_CACHE_PREFIX + token, JSON.stringify(sessionData), SESSION_DURATION_SECONDS);

    // Bootstrap the approved matrix once, only for a verified Admin. This also
    // creates the missing Permissions sheet so a blank deployment can recover.
    if (String(user.Role).trim() === 'Admin' && !getPermissionRowsSafe_().some(p => String(p.Module).trim() === 'RolesPermissions')) {
      const migration = migrateRbacPermissions(token);
      if (!migration.success) throw new Error(migration.message);
      permissions = getRolePermissions_(user.Role);
      sessionData.permissions = permissions;
      cache.put(SESSION_CACHE_PREFIX + token, JSON.stringify(sessionData), SESSION_DURATION_SECONDS);
    }

    // Update LastLogin
    const rowIndex = findRowIndexById_(SHEET_NAMES.USERS, 'UserID', user.UserID);
    if (rowIndex !== -1) {
      const sheet = getSheet_(SHEET_NAMES.USERS);
      const headers = sheet.getDataRange().getValues()[0];
      const lastLoginCol = headers.indexOf('LastLogin') + 1;
      if (lastLoginCol > 0) {
        sheet.getRange(rowIndex, lastLoginCol).setValue(getCurrentTimestamp_());
      }
    }

    writeLog_(username, 'LOGIN_SUCCESS', 'เข้าสู่ระบบสำเร็จ');

    const requireChange = (String(user.RequirePasswordChange).toUpperCase() === 'TRUE');

    return buildResponse_(true, {
      token: token,
      userId: user.UserID,
      username: user.Username,
      fullName: user.FullName,
      role: user.Role,
      requirePasswordChange: requireChange,
      permissions: permissions
    }, 'เข้าสู่ระบบสำเร็จ');

  } catch (error) {
    writeLog_(username, 'LOGIN_ERROR', error.message);
    return buildResponse_(false, null, 'เกิดข้อผิดพลาด: ' + error.message);
  }
}

function createSessionToken_() {
  const uuid = Utilities.getUuid();
  return uuid.replace(/-/g, '');
}

function logoutUser(token) {
  try {
    validateRequired_(token, 'Token');

    const cache = CacheService.getScriptCache();
    const sessionRaw = cache.get(SESSION_CACHE_PREFIX + token);

    if (sessionRaw) {
      const session = JSON.parse(sessionRaw);
      writeLog_(session.username, 'LOGOUT', 'ออกจากระบบ');
    }

    cache.remove(SESSION_CACHE_PREFIX + token);
    return buildResponse_(true, null, 'ออกจากระบบสำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, 'เกิดข้อผิดพลาด: ' + error.message);
  }
}

// ==================== SESSION & PERMISSIONS ====================

function getSession_(token) {
  try {
    if (!token) return null;
    const cache = CacheService.getScriptCache();
    const sessionRaw = cache.get(SESSION_CACHE_PREFIX + token);
    if (!sessionRaw) return null;
    return JSON.parse(sessionRaw);
  } catch (error) {
    Logger.log('getSession ผิดพลาด: ' + error.message);
    return null;
  }
}

// ==================== CACHE HELPERS ====================

function getCachedSheetObjects_(sheetName, cacheMinutes) {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'CACHE_' + sheetName;
  const cachedData = cache.get(cacheKey);
  if (cachedData) {
    try {
      return JSON.parse(cachedData);
    } catch(e) { }
  }
  const data = sheetToObjects_(sheetName);
  cache.put(cacheKey, JSON.stringify(data), cacheMinutes * 60);
  return data;
}

function clearSheetCache_(sheetName) {
  CacheService.getScriptCache().remove('CACHE_' + sheetName);
}

function validateSession(token) {
  try {
    const session = getSession_(token);
    if (!session) {
      return buildResponse_(false, null, 'Session หมดอายุ กรุณาเข้าสู่ระบบใหม่');
    }

    const currentUser = getCurrentSessionUser_(session);
    const currentSession = buildCurrentSession_(session, currentUser);
    const cache = CacheService.getScriptCache();
    cache.put(SESSION_CACHE_PREFIX + token, JSON.stringify(currentSession), SESSION_DURATION_SECONDS);

    return buildResponse_(true, currentSession, 'Session ใช้งานได้');
  } catch (error) {
    return buildResponse_(false, null, 'เกิดข้อผิดพลาด: ' + error.message);
  }
}

function requireLogin_(token) {
  const session = getSession_(token);
  if (!session) {
    throw new Error('กรุณาเข้าสู่ระบบก่อนใช้งาน');
  }
  return session;
}

function requireAdmin_(token) {
  const session = getSession_(token);
  if (!session) {
    throw new Error('Session หมดอายุ กรุณาเข้าสู่ระบบใหม่');
  }
  if (session.role !== 'Admin') {
    throw new Error('คุณไม่มีสิทธิ์ในการดำเนินการนี้ (ต้องเป็น Admin เท่านั้น)');
  }
  return session;
}

function getRolePermissions_(role) {
  // A missing sheet is treated exactly like an empty matrix: deny all.
  const permissionsSheet = getPermissionRowsSafe_();
  const rolePerms = permissionsSheet.filter(p => String(p.Role).trim() === String(role).trim());
  const permMap = {};

  rolePerms.forEach(p => {
    const moduleName = String(p.Module || '').trim();
    if (!moduleName) return;

    const modulePerms = {};
    Object.keys(PERMISSION_COLUMNS).forEach(action => {
      const column = PERMISSION_COLUMNS[action];
      // Missing column, row, or value is an explicit deny.
      modulePerms[action] = String(p[column]).trim().toUpperCase() === 'TRUE';
    });
    permMap[moduleName] = modulePerms;
  });
  return permMap;
}

function requirePermission_(token, module, action) {
  const session = requireLogin_(token);
  const currentUser = getCurrentSessionUser_(session);
  const perms = getRolePermissions_(currentUser.Role);
  const modulePerms = perms[module];
  if (!modulePerms || !modulePerms[action]) {
    throw new Error('คุณไม่มีสิทธิ์ (' + action + ') ในโมดูล ' + module);
  }
  return buildCurrentSession_(session, currentUser);
}

/** Role and account status are read from Users for every protected action. */
function getCurrentSessionUser_(session) {
  // Use a 1-minute cache to vastly improve API speed while retaining fast revocation
  const user = getCachedSheetObjects_(SHEET_NAMES.USERS, 1)
    .find(u => String(u.UserID) === String(session.userId));

  if (!user || String(user.Status).trim() !== 'Active') {
    throw new Error('บัญชีผู้ใช้นี้ไม่พร้อมใช้งาน');
  }
  if (!VALID_SYSTEM_ROLES.includes(String(user.Role).trim())) {
    throw new Error('Role ของผู้ใช้ไม่ถูกต้อง');
  }
  return user;
}

function buildCurrentSession_(session, user) {
  return {
    userId: user.UserID,
    username: user.Username,
    fullName: user.FullName,
    role: user.Role,
    permissions: getRolePermissions_(user.Role)
  };
}

// ==================== USER MANAGEMENT ====================

function getUserList(token) {
  try {
    requirePermission_(token, 'Users', 'view');
    const users = sheetToObjects_(SHEET_NAMES.USERS).map(u => ({
      userId: u.UserID,
      username: u.Username,
      fullName: u.FullName,
      role: u.Role,
      status: u.Status,
      lastLogin: u.LastLogin,
      requirePasswordChange: u.RequirePasswordChange
    }));
    return buildResponse_(true, users, 'ดึงรายชื่อผู้ใช้สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

function createUser(token, userData) {
  try {
    const session = requirePermission_(token, 'Users', 'create');
    requirePermission_(token, 'Users', 'changeRole');

    validateRequired_(userData.username, 'ชื่อผู้ใช้');
    validateRequired_(userData.password, 'รหัสผ่าน');
    validateRequired_(userData.fullName, 'ชื่อ-นามสกุล');
    validateRequired_(userData.role, 'สิทธิ์การใช้งาน');
    validateSystemRole_(userData.role);

    const users = sheetToObjects_(SHEET_NAMES.USERS);
    const existing = users.find(u => String(u.Username).trim() === String(userData.username).trim());
    if (existing) {
      throw new Error('มีชื่อผู้ใช้นี้อยู่ในระบบแล้ว');
    }

    const newUserId = generateNextId_(SHEET_NAMES.USERS, 'UserID', 'U');
    const salt = generateSalt_();
    const sheet = getSheet_(SHEET_NAMES.USERS);

    // Headers: UserID, Username, Password, Salt, FullName, Role, Status, LastLogin, RequirePasswordChange, CreatedAt
    sheet.appendRow([
      newUserId,
      userData.username,
      hashPassword_(userData.password, salt),
      salt,
      userData.fullName,
      userData.role,
      'Active',
      '', // LastLogin
      'TRUE', // บังคับเปลี่ยนรหัส
      getCurrentTimestamp_()
    ]);

    writeRequiredAuditLog_(session.username, 'CREATE_USER', {
      entityType: 'User', entityId: newUserId, username: userData.username, role: userData.role
    });
    clearSheetCache_(SHEET_NAMES.USERS); // Invalidate cache
    return buildResponse_(true, { userId: newUserId }, 'เพิ่มผู้ใช้สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

function editUser(token, userData) {
  try {
    const session = requirePermission_(token, 'Users', 'edit');
    validateRequired_(userData.userId, 'รหัสผู้ใช้');
    validateRequired_(userData.fullName, 'ชื่อ-นามสกุล');
    validateRequired_(userData.role, 'สิทธิ์การใช้งาน');

    validateSystemRole_(userData.role);
    const existingUser = sheetToObjects_(SHEET_NAMES.USERS)
      .find(u => String(u.UserID) === String(userData.userId));
    if (existingUser && String(existingUser.Role).trim() !== String(userData.role).trim()) {
      requirePermission_(token, 'Users', 'changeRole');
    }

    const rowIndex = findRowIndexById_(SHEET_NAMES.USERS, 'UserID', userData.userId);
    if (rowIndex === -1) throw new Error('ไม่พบข้อมูลผู้ใช้');

    const sheet = getSheet_(SHEET_NAMES.USERS);
    const headers = sheet.getDataRange().getValues()[0];

    sheet.getRange(rowIndex, headers.indexOf('FullName') + 1).setValue(userData.fullName);
    sheet.getRange(rowIndex, headers.indexOf('Role') + 1).setValue(userData.role);

    writeRequiredAuditLog_(session.username, 'EDIT_USER', {
      entityType: 'User', entityId: userData.userId, fullName: userData.fullName, role: userData.role
    });
    clearSheetCache_(SHEET_NAMES.USERS); // Invalidate cache
    return buildResponse_(true, null, 'แก้ไขผู้ใช้สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

function toggleUserStatus(token, userId, status) {
  try {
    const normalizedStatus = String(status || '').trim();
    if (!['Active', 'Inactive'].includes(normalizedStatus)) {
      throw new Error('สถานะผู้ใช้ไม่ถูกต้อง');
    }
    const session = requirePermission_(token, 'Users', normalizedStatus === 'Active' ? 'activate' : 'deactivate');
    if (session.userId === userId) {
      throw new Error('ไม่สามารถระงับการใช้งานตัวเองได้');
    }

    const rowIndex = findRowIndexById_(SHEET_NAMES.USERS, 'UserID', userId);
    if (rowIndex === -1) throw new Error('ไม่พบข้อมูลผู้ใช้');

    const sheet = getSheet_(SHEET_NAMES.USERS);
    const headers = sheet.getDataRange().getValues()[0];
    sheet.getRange(rowIndex, headers.indexOf('Status') + 1).setValue(normalizedStatus);

    writeRequiredAuditLog_(session.username, 'TOGGLE_USER_STATUS', {
      entityType: 'User', entityId: userId, status: normalizedStatus
    });
    clearSheetCache_(SHEET_NAMES.USERS); // Invalidate cache
    return buildResponse_(true, null, 'เปลี่ยนสถานะผู้ใช้สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

function resetPasswordByAdmin(token, userId, newPassword) {
  try {
    const session = requirePermission_(token, 'Users', 'resetPassword');
    validateRequired_(newPassword, 'รหัสผ่านใหม่');

    const rowIndex = findRowIndexById_(SHEET_NAMES.USERS, 'UserID', userId);
    if (rowIndex === -1) throw new Error('ไม่พบข้อมูลผู้ใช้');

    const sheet = getSheet_(SHEET_NAMES.USERS);
    const headers = sheet.getDataRange().getValues()[0];

    const salt = generateSalt_();
    sheet.getRange(rowIndex, headers.indexOf('Salt') + 1).setValue(salt);
    sheet.getRange(rowIndex, headers.indexOf('Password') + 1).setValue(hashPassword_(newPassword, salt));
    sheet.getRange(rowIndex, headers.indexOf('RequirePasswordChange') + 1).setValue('TRUE');

    writeRequiredAuditLog_(session.username, 'RESET_PASSWORD', { entityType: 'User', entityId: userId });
    clearSheetCache_(SHEET_NAMES.USERS); // Invalidate cache
    return buildResponse_(true, null, 'รีเซ็ตรหัสผ่านสำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

function changePassword(token, oldPassword, newPassword) {
  try {
    const session = requireLogin_(token);
    validateRequired_(oldPassword, 'รหัสผ่านเดิม');
    validateRequired_(newPassword, 'รหัสผ่านใหม่');

    const users = sheetToObjects_(SHEET_NAMES.USERS);
    const user = users.find(u => String(u.UserID) === String(session.userId));
    if (!user) throw new Error('ไม่พบข้อมูลผู้ใช้');

    const userSalt = user.Salt || '';
    if (String(user.Password) !== hashPassword_(oldPassword, userSalt) && String(user.Password) !== hashPassword_(oldPassword, '')) {
      throw new Error('รหัสผ่านเดิมไม่ถูกต้อง');
    }

    const rowIndex = findRowIndexById_(SHEET_NAMES.USERS, 'UserID', session.userId);
    const sheet = getSheet_(SHEET_NAMES.USERS);
    const headers = sheet.getDataRange().getValues()[0];

    const newSalt = generateSalt_();
    sheet.getRange(rowIndex, headers.indexOf('Salt') + 1).setValue(newSalt);
    sheet.getRange(rowIndex, headers.indexOf('Password') + 1).setValue(hashPassword_(newPassword, newSalt));

    const requireChangeCol = headers.indexOf('RequirePasswordChange') + 1;
    if (requireChangeCol > 0) {
      sheet.getRange(rowIndex, requireChangeCol).setValue('FALSE');
    }

    writeLog_(session.username, 'CHANGE_PWD', 'ผู้ใช้เปลี่ยนรหัสผ่านเอง');
    clearSheetCache_(SHEET_NAMES.USERS); // Invalidate cache
    return buildResponse_(true, null, 'เปลี่ยนรหัสผ่านสำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

/**
 * Completes a mandatory first-login password change from a native form POST.
 * Possession of the short-lived server session token is required; the prior
 * password is never copied into an HTML form or URL.
 */
function changeInitialPasswordWithSession_(token, newPassword) {
  try {
    const session = requireLogin_(token);
    validateRequired_(newPassword, 'รหัสผ่านใหม่');

    const users = sheetToObjects_(SHEET_NAMES.USERS);
    const user = users.find(u => String(u.UserID) === String(session.userId));
    if (!user) throw new Error('ไม่พบข้อมูลผู้ใช้');
    if (String(user.RequirePasswordChange).trim().toUpperCase() !== 'TRUE') {
      throw new Error('บัญชีนี้ไม่อยู่ในสถานะบังคับเปลี่ยนรหัสผ่าน');
    }

    const rowIndex = findRowIndexById_(SHEET_NAMES.USERS, 'UserID', session.userId);
    if (rowIndex === -1) throw new Error('ไม่พบข้อมูลผู้ใช้');
    const sheet = getSheet_(SHEET_NAMES.USERS);
    const headers = sheet.getDataRange().getValues()[0];
    const salt = generateSalt_();

    sheet.getRange(rowIndex, headers.indexOf('Salt') + 1).setValue(salt);
    sheet.getRange(rowIndex, headers.indexOf('Password') + 1).setValue(hashPassword_(newPassword, salt));
    const requireChangeColumn = headers.indexOf('RequirePasswordChange') + 1;
    if (requireChangeColumn > 0) sheet.getRange(rowIndex, requireChangeColumn).setValue('FALSE');

    clearSheetCache_(SHEET_NAMES.USERS);
    const currentUser = getCurrentSessionUser_(session);
    const currentSession = buildCurrentSession_(session, currentUser);
    CacheService.getScriptCache().put(SESSION_CACHE_PREFIX + token, JSON.stringify(currentSession), SESSION_DURATION_SECONDS);
    writeLog_(session.username, 'CHANGE_PWD', 'ผู้ใช้เปลี่ยนรหัสผ่านครั้งแรกสำเร็จ');

    return buildResponse_(true, Object.assign({ token: token, requirePasswordChange: false }, currentSession), 'เปลี่ยนรหัสผ่านสำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== RBAC ADMINISTRATION ====================

const RBAC_MODULES = [
  'Dashboard', 'Users', 'Products', 'Categories', 'Customers', 'Orders',
  'Inventory', 'Reports', 'Automation', 'AuditLogs', 'Settings', 'API / Webhook',
  'RolesPermissions'
];

const RBAC_BASE_ACTIONS = [
  'view', 'create', 'edit', 'delete', 'approve', 'cancel', 'export',
  'stockIn', 'stockOut', 'adjustment', 'manage'
];

/** The approved matrix is used only to seed the Permissions sheet, never to authorize a request. */
const APPROVED_PERMISSION_MATRIX = {
  Admin: {
    Dashboard: ['view'], Users: ['view', 'create', 'edit', 'delete', 'manage', 'resetPassword', 'changeRole', 'activate', 'deactivate'],
    Products: ['view', 'create', 'edit', 'delete', 'activate', 'deactivate'], Categories: ['view', 'create', 'edit', 'delete'],
    Customers: ['view', 'create', 'edit', 'delete'], Orders: ['view', 'create', 'edit', 'delete', 'approve', 'cancel', 'export'],
    Inventory: ['view', 'export', 'stockIn', 'stockOut', 'adjustment'], Reports: ['view', 'export'],
    Automation: ['view', 'create', 'edit', 'manage', 'enable', 'disable'], AuditLogs: ['view', 'export'],
    Settings: ['view', 'edit', 'manage'], 'API / Webhook': ['view', 'manage'], RolesPermissions: ['view', 'edit', 'manage']
  },
  Manager: {
    Dashboard: ['view'], Users: ['view'], Products: ['view', 'create', 'edit'], Categories: ['view', 'create', 'edit'],
    Customers: ['view', 'create', 'edit'], Orders: ['view', 'create', 'edit', 'approve', 'cancel', 'export'],
    Inventory: ['view', 'approve', 'export'], Reports: ['view', 'export'], Automation: ['view'], AuditLogs: ['view'], Settings: ['view']
  },
  Sales: {
    Dashboard: ['view'], Products: ['view'], Categories: ['view'], Customers: ['view', 'create', 'edit'],
    Orders: ['view', 'create', 'edit', 'cancel', 'export'], Reports: ['view', 'export']
  },
  Stock: {
    Dashboard: ['view'], Products: ['view'], Categories: ['view'], Customers: ['view'], Orders: ['view'],
    Inventory: ['view', 'stockIn', 'stockOut', 'adjustment'], Reports: ['view', 'export']
  },
  Viewer: {
    Dashboard: ['view'], Products: ['view'], Categories: ['view'], Customers: ['view'], Orders: ['view'], Inventory: ['view'], Reports: ['view']
  }
};

function getPermissionRowsSafe_() {
  try {
    // Cache permissions for 10 minutes to avoid redundant sheet reads
    return getCachedSheetObjects_(SHEET_NAMES.PERMISSIONS, 10);
  } catch (error) {
    return [];
  }
}

function getOrCreatePermissionsSheet_() {
  const spreadsheet = getSpreadsheet_();
  return spreadsheet.getSheetByName(SHEET_NAMES.PERMISSIONS) || spreadsheet.insertSheet(SHEET_NAMES.PERMISSIONS);
}

function validateSystemRole_(role) {
  if (!VALID_SYSTEM_ROLES.includes(String(role).trim())) {
    throw new Error('Role ไม่ถูกต้อง');
  }
}

function requireRolesPermissionsManage_(token) {
  const session = requireLogin_(token);
  const currentUser = getCurrentSessionUser_(session);
  const configured = getPermissionRowsSafe_()
    .some(p => String(p.Module).trim() === 'RolesPermissions');

  // One-time bootstrap: only an existing Admin can seed an empty/unmigrated matrix.
  if (!configured && String(currentUser.Role).trim() === 'Admin') {
    return buildCurrentSession_(session, currentUser);
  }
  return requirePermission_(token, 'RolesPermissions', 'manage');
}

function getPermissionMatrix(token) {
  try {
    requirePermission_(token, 'RolesPermissions', 'view');
    return buildResponse_(true, sheetToObjects_(SHEET_NAMES.PERMISSIONS), 'ดึง Permission Matrix สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

/** Seeds the approved Matrix and preserves all Users; it is safe to re-run. */
function migrateRbacPermissions(token) {
  try {
    const session = requireRolesPermissionsManage_(token);
    const sheet = getOrCreatePermissionsSheet_();
    const requiredHeaders = ['Role', 'Module'].concat(Object.keys(PERMISSION_COLUMNS).map(k => PERMISSION_COLUMNS[k]));
    let headers = sheet.getDataRange().getValues()[0];

    if (headers.length === 1 && String(headers[0]).trim() === '') {
      sheet.getRange(1, 1, 1, requiredHeaders.length).setValues([requiredHeaders]);
      headers = requiredHeaders.slice();
    }

    requiredHeaders.forEach(header => {
      if (!headers.includes(header)) {
        sheet.getRange(1, headers.length + 1).setValue(header);
        headers.push(header);
      }
    });

    const existingRows = getPermissionRowsSafe_();
    const rowByKey = {};
    existingRows.forEach(row => { rowByKey[String(row.Role).trim() + '|' + String(row.Module).trim()] = row; });

    VALID_SYSTEM_ROLES.forEach(role => {
      RBAC_MODULES.forEach(module => {
        const key = role + '|' + module;
        const permissions = (APPROVED_PERMISSION_MATRIX[role] && APPROVED_PERMISSION_MATRIX[role][module]) || [];
        const values = headers.map(header => {
          if (header === 'Role') return role;
          if (header === 'Module') return module;
          const action = Object.keys(PERMISSION_COLUMNS).find(k => PERMISSION_COLUMNS[k] === header);
          return action ? (permissions.includes(action) ? 'TRUE' : 'FALSE') : (rowByKey[key] ? rowByKey[key][header] : '');
        });

        const rowNumber = findPermissionRow_(sheet, headers, role, module);
        if (rowNumber === -1) sheet.appendRow(values);
        else sheet.getRange(rowNumber, 1, 1, values.length).setValues([values]);
      });
    });

    // Preserve legacy users and only rename the retired Staff role.
    migrateLegacyStaffRoles_();
    writeRequiredAuditLog_(session.username, 'MIGRATE_RBAC_PERMISSIONS', { roles: VALID_SYSTEM_ROLES, modules: RBAC_MODULES });
    clearSheetCache_(SHEET_NAMES.PERMISSIONS); // Invalidate cache
    return buildResponse_(true, null, 'อัปเดต Permission Matrix และ map Staff เป็น Sales สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

function findPermissionRow_(sheet, headers, role, module) {
  const rows = sheet.getDataRange().getValues();
  const roleColumn = headers.indexOf('Role');
  const moduleColumn = headers.indexOf('Module');
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][roleColumn]).trim() === role && String(rows[i][moduleColumn]).trim() === module) return i + 1;
  }
  return -1;
}

function migrateLegacyStaffRoles_() {
  const sheet = getSheet_(SHEET_NAMES.USERS);
  const headers = sheet.getDataRange().getValues()[0];
  const roleColumn = headers.indexOf('Role') + 1;
  if (roleColumn < 1 || sheet.getLastRow() < 2) return;

  const values = sheet.getRange(2, roleColumn, sheet.getLastRow() - 1, 1).getValues();
  values.forEach((row, index) => {
    if (String(row[0]).trim() === 'Staff') sheet.getRange(index + 2, roleColumn).setValue('Sales');
  });
}

function deleteUser(token, userId) {
  try {
    const session = requirePermission_(token, 'Users', 'delete');
    if (String(session.userId) === String(userId)) throw new Error('ไม่สามารถลบบัญชีของตนเอง');
    const rowIndex = findRowIndexById_(SHEET_NAMES.USERS, 'UserID', userId);
    if (rowIndex === -1) throw new Error('ไม่พบข้อมูลผู้ใช้');
    const sheet = getSheet_(SHEET_NAMES.USERS);
    const statusColumn = sheet.getDataRange().getValues()[0].indexOf('Status') + 1;
    sheet.getRange(rowIndex, statusColumn).setValue('Deleted'); // Soft delete preserves history and auditability.
    writeRequiredAuditLog_(session.username, 'DELETE_USER', { entityType: 'User', entityId: userId, deletion: 'soft' });
    clearSheetCache_(SHEET_NAMES.USERS); // Invalidate cache
    return buildResponse_(true, null, 'ลบผู้ใช้สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

function getAuditLogList(token, filters) {
  try {
    requirePermission_(token, 'AuditLogs', 'view');
    filters = filters || {};
    let logs = sheetToObjects_(SHEET_NAMES.LOGS);
    if (filters.action) logs = logs.filter(log => String(log.Action) === String(filters.action));
    if (filters.user) logs = logs.filter(log => String(log.User) === String(filters.user));
    return buildResponse_(true, logs.sort((a, b) => new Date(b.Timestamp) - new Date(a.Timestamp)), 'ดึง Audit Logs สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

function exportAuditLogsCsv(token) {
  try {
    const session = requirePermission_(token, 'AuditLogs', 'export');
    const logs = sheetToObjects_(SHEET_NAMES.LOGS);
    const headers = ['LogID', 'Timestamp', 'User', 'Action', 'Detail'];
    const csv = '\uFEFF' + [headers].concat(logs.map(log => headers.map(header => String(log[header] || '').replace(/"/g, '""'))))
      .map(row => row.map(value => '"' + value + '"').join(',')).join('\n');
    const file = DriveApp.createFile('SIMS_AuditLogs_' + getCurrentTimestamp_().replace(/[: ]/g, '-') + '.csv', csv, MimeType.CSV);
    writeRequiredAuditLog_(session.username, 'EXPORT_AUDIT_LOGS', { rowCount: logs.length });
    return buildResponse_(true, { fileUrl: file.getUrl(), fileName: file.getName() }, 'Export Audit Logs สำเร็จ');
  } catch (error) {
    return buildResponse_(false, null, error.message);
  }
}

// ==================== MIGRATION ====================

function migrateUsersToV2_() {
  try {
    const sheet = getSheet_(SHEET_NAMES.USERS);
    let headers = sheet.getDataRange().getValues()[0];

    // ตรวจสอบคอลัมน์ใหม่ ถ้าไม่มีให้แทรก
    if (!headers.includes('Salt')) {
      sheet.insertColumnAfter(3); // สมมติว่า 3 คือ Password
      sheet.getRange(1, 4).setValue('Salt');
      headers = sheet.getDataRange().getValues()[0]; // โหลด headers ใหม่
    }

    if (!headers.includes('LastLogin')) {
      sheet.insertColumnAfter(headers.indexOf('Status') + 1);
      sheet.getRange(1, headers.indexOf('Status') + 2).setValue('LastLogin');
      headers = sheet.getDataRange().getValues()[0];
    }

    if (!headers.includes('RequirePasswordChange')) {
      sheet.insertColumnAfter(headers.indexOf('LastLogin') + 1);
      sheet.getRange(1, headers.indexOf('LastLogin') + 2).setValue('RequirePasswordChange');
      headers = sheet.getDataRange().getValues()[0];
    }

    const data = sheet.getDataRange().getValues();

    const roleCol = headers.indexOf('Role');
    const pwdCol = headers.indexOf('Password');
    const saltCol = headers.indexOf('Salt');
    const reqChangeCol = headers.indexOf('RequirePasswordChange');

    for (let i = 1; i < data.length; i++) {
      let isChanged = false;

      // อัปเดต Role
      if (String(data[i][roleCol]) === 'Staff') {
        sheet.getRange(i + 1, roleCol + 1).setValue('Sales');
        isChanged = true;
      }

      // อัปเดต Password Salt
      if (!data[i][saltCol]) {
        const newSalt = generateSalt_();
        const defaultPassword = 'password123'; // รีเซ็ตรหัสผ่านทุกคนเป็นค่าเริ่มต้นชั่วคราว
        sheet.getRange(i + 1, saltCol + 1).setValue(newSalt);
        sheet.getRange(i + 1, pwdCol + 1).setValue(hashPassword_(defaultPassword, newSalt));
        sheet.getRange(i + 1, reqChangeCol + 1).setValue('TRUE'); // บังคับเปลี่ยน
        isChanged = true;
      }

      if (isChanged) {
        Logger.log('Migrated row: ' + (i + 1));
      }
    }
    Logger.log('Migration สำเร็จ');
  } catch (error) {
    Logger.log('Migration ล้มเหลว: ' + error.message);
  }
}

// ==================== TEST FUNCTION ====================

function testAuth_() {
  Logger.log('Auth module test placeholder');
}
