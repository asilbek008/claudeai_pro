/** Ruxsatlar: kalit -> ko'rinadigan nom. */
export const PERMISSIONS = {
  'sales.create': 'Sotish va qarz qabul qilish',
  'sales.price': "Sotuvda narxni o'zgartirish",
  'sales.cancel': 'Qaytarish va bekor qilish',
  'customers.manage': "Mijoz qo'shish",
  'customers.credit': 'Qarz limiti va ulgurji narx belgilash',
  'purchases.manage': 'Yetkazib beruvchi va xarid',
  'products.manage': 'Mahsulot, narx va tannarx',
  'stock.manage': 'Ombor kirim-chiqimi',
  'expenses.manage': 'Xarajatlar',
  'profit.view': 'Foyda hisobotlari va tannarxni ko‘rish',
  'users.manage': 'Xodimlarni boshqarish',
  'settings.manage': 'Biznes sozlamalari',
};

export const SUPER = 'superadmin';

/** Boshlang'ich lavozimlar. Super admin ularni o'zgartirishi mumkin. */
export const DEFAULT_ROLES = [
  ['admin', 'Administrator', Object.keys(PERMISSIONS)],
  ['manager', 'Menejer', ['sales.create', 'sales.price', 'sales.cancel', 'customers.manage', 'customers.credit', 'purchases.manage',
    'products.manage', 'stock.manage', 'expenses.manage', 'profit.view']],
  ['cashier', 'Kassir', ['sales.create', 'customers.manage']],
  ['seller', 'Sotuvchi', ['sales.create']],
  ['warehouse', 'Omborchi', ['stock.manage']],
  ['accountant', 'Buxgalter', ['expenses.manage', 'profit.view']],
];
