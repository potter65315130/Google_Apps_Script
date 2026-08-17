# 🚀 Sales & Inventory Management System (Google Apps Script)

ระบบจัดการการขายและคลังสินค้า (Sales & Inventory Management System) พัฒนาบน **Google Apps Script (GAS)** ร่วมกับ **Google Sheets** เพื่อจัดการสินค้า สต็อก ออเดอร์ ลูกค้า รายงาน และการแจ้งเตือนแบบอัตโนมัติ

---

## 📁 โครงสร้างโปรเจกต์ (Project Architecture)

โปรเจกต์นี้จัดโครงสร้างตามหลัก **Modular Enterprise Architecture** เพื่อรองรับการพัฒนาต่อยอดที่ง่าย ปลอดภัย และเป็นระเบียบ:

```text
Google_Apps/
├── .clasp.json                  # การตั้งค่า Clasp CLI (rootDir: "./src")
├── README.md                    # คู่มือสถาปัตยกรรมและการพัฒนาโปรเจกต์
└── src/
    ├── appsscript.json          # Google Apps Script Manifest (Timezone, Scopes, Web App config)
    ├── server/                  # 🧠 Server-Side Business Logic & API (Apps Script Engine)
    │   ├── Code.js              # Web App Entry Point (doGet, Dynamic Template Router)
    │   ├── API.js               # REST API Router & Controllers (GET, POST, PUT, DELETE)
    │   ├── Auth.js              # Service สำหรับการยืนยันตัวตน และจัดการ Session / Permissions
    │   ├── Category.js          # Domain Logic สำหรับหมวดหมู่สินค้า
    │   ├── Customer.js          # Domain Logic สำหรับการจัดการข้อมูลลูกค้า
    │   ├── Dashboard.js         # Analytics Services สำหรับคำนวณ KPI & Summary Cards
    │   ├── Inventory.js        # Stock Management Services (ปรับสต็อก, แจ้งเตือนสินค้าคงเหลือต่ำ)
    │   ├── Order.js             # Order Transaction Services & Billing/Invoicing
    │   ├── Product.js           # Domain Logic สำหรับจัดการข้อมูลสินค้า (CRUD & Pricing)
    │   ├── Report.js            # Reporting Engine (สรุปยอดขาย, Export ข้อมูล)
    │   ├── Trigger.js           # Time-driven Background Jobs & Automated Tasks
    │   └── Utils.js             # Shared Server Helpers, Spreadsheet Readers & Logger
    └── client/                  # 🎨 Client-Side UI (Web App View Layer)
        ├── views/               # หน้าจอการใช้งานแต่ละโมดูล (HTML Views)
        │   ├── login.html       # หน้าเข้าสู่ระบบ
        │   ├── dashboard.html   # หน้าแดชบอร์ดสรุปผลภาพรวม
        │   ├── products.html    # หน้าจัดการข้อมูลสินค้า
        │   ├── customers.html   # หน้าจัดการข้อมูลลูกค้า
        │   ├── orders.html      # หน้าสร้างและประมวลผลออเดอร์
        │   ├── reports.html     # หน้าออกรายงานและวิเคราะห์ยอดขาย
        │   ├── users.html       # หน้าจัดการผู้ใช้งานและสิทธิ์
        │   ├── categories.html # หน้าจัดการหมวดหมู่สินค้า
        │   ├── inventory.html  # หน้าตรวจนับสต็อกและความเคลื่อนไหวสินค้า
        │   └── automation.html # หน้าตั้งค่าการทำงานอัตโนมัติ / Line Notify
        └── components/          # Reusable UI Layout Components & Script Engine
            ├── style.html       # Global CSS Design Tokens, Responsive Layout & Glassmorphism UI
            └── script.html      # Core JS Bridge, Modal Handler & Server Call Wrappers (`google.script.run`)
```

---

## 🛠️ สถาปัตยกรรมทางเทคนิค (Technical Architecture)

1. **Routing System & Dynamic Includes**:
   - `doGet(e)` ใน `src/server/Code.js` ทำหน้าที่เป็น Central Router ค้นหาและ Render View จาก `src/client/views/`
   - `include(filename)` รองรับการค้นหาไฟล์ CSS/JS Components จาก `src/client/components/` โดยอัตโนมัติ

2. **REST API Interface**:
   - `src/server/API.js` ให้บริการ REST API endpoints สำหรับการเชื่อมต่อกับระบบภายนอก (ผ่าน API Key Authentication)
   - เนื่องจาก Google Apps Script Web App รองรับ URL เดียว (`.../exec`) จึงจำลอง Resource Routing ผ่าน query parameter `api=` แทน URL path โดยตรง
   - รองรับ Resource endpoints:
     - `GET  {WEB_APP_URL}?api=products&apiKey=YOUR_KEY` — ดึงรายการสินค้า (รองรับ `?keyword=` สำหรับค้นหา)
     - `GET  {WEB_APP_URL}?api=customers&apiKey=YOUR_KEY` — ดึงรายการลูกค้า (รองรับ `?keyword=` สำหรับค้นหา)
     - `GET  {WEB_APP_URL}?api=orders&apiKey=YOUR_KEY` — ดึงรายการออเดอร์ (รองรับ `?status=`, `?startDate=`, `?endDate=`, `?orderId=` สำหรับกรอง/ดูรายละเอียด)
     - `POST {WEB_APP_URL}` พร้อม body JSON `{ apiKey, api: 'orders', action: 'create', data: {...} }` — สร้างออเดอร์ใหม่
     - `POST {WEB_APP_URL}` พร้อม body JSON `{ apiKey, api: 'products', action: 'create', data: {...} }` — เพิ่มสินค้าใหม่
     - `POST {WEB_APP_URL}` พร้อม body JSON `{ apiKey, api: 'products', action: 'update', productId, data: {...} }` — แก้ไขสินค้า (จำลอง PUT)
     - `POST {WEB_APP_URL}` พร้อม body JSON `{ apiKey, api: 'products', action: 'delete', productId }` — ลบสินค้าแบบ Soft Delete (จำลอง DELETE)

3. **Background Job Automation**:
   - `src/server/Trigger.js` จัดการ Time-driven Triggers สำหรับสรุปยอดขายประจำวัน/เดือน และแจ้งเตือนสต็อกสินค้าต่ำผ่าน Line Notify / Email

---

## 💻 การพัฒนาและการ Sync โค้ดด้วย Clasp (Development Workflow)

โปรเจกต์นี้ตั้งค่าการใช้งาน **Google Clasp CLI** ไว้ในระดับ `src/` directory

### 1. การดึงโค้ดลงมา (Pull)
```bash
clasp pull
```

### 2. การส่งโค้ดขึ้น Google Apps Script (Push)
```bash
clasp push
```

### 3. การเปิด Apps Script Editor
```bash
clasp open
```

---

## 🛡️ แนวทางการพัฒนาต่อยอด (Developer Guidelines)

1. **การเพิ่มหน้าใหม่ (New HTML View)**:
   - เพิ่มไฟล์ HTML ใน `src/client/views/<new-page>.html`
   - เพิ่มชื่อหน้าใน `allowedPages` ที่ `src/server/Code.js`
2. **การเพิ่ม Business Logic (Server Service)**:
   - สร้างไฟล์ Service ใหม่ใน `src/server/<Service>.js`
   - ใช้ `buildResponse_(success, data, message)` จาก `Utils.js` ในการส่งค่ากลับ
3. **การปรับแต่ง UI Design System**:
   - ปรับแก้ CSS variables หรือ Utility Classes ใน `src/client/components/style.html`
#   G o o g l e _ A p p s _ S c r i p t  
 