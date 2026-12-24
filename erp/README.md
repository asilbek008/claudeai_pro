# Universal ERP

Har qanday kichik va o'rta biznes uchun boshqaruv tizimi: do'kon, xizmat, ishlab chiqarish, o'quv markazi, restoran.

## Ishga tushirish

Node.js 22.13 yoki yangiroq kerak. Qo'shimcha paket o'rnatilmaydi.

```bash
cd erp
npm start        # http://127.0.0.1:3000
npm test
```

Birinchi ochilganda biznes nomi, turi va super admin paroli so'raladi.
Ma'lumotlar `data/erp.db` faylida saqlanadi (gitga qo'shilmaydi).

### Zaxira va tiklash

Nusxalar `data/backups/` papkasiga tushadi. Ular shu diskning o'zida, shuning uchun boshqa
diskka yozish uchun `ERP_BACKUP_DIR` ni ko'rsating. Tiklash: serverni to'xtating, kerakli
nusxani `data/erp.db` o'rniga ko'chiring va serverni qayta ishga tushiring.

Tizim hozircha shu kompyuterda ishlashga mo'ljallangan. Internetga chiqarishdan oldin
HTTPS va kirishga urinishlarni cheklash qo'shilishi shart.

## Tayyor (1-bosqich)

- Bitta super admin va lavozimlar (Administrator, Menejer, Kassir, Sotuvchi, Omborchi, Buxgalter).
  Super admin yangi lavozim qo'shadi va har biriga ruxsatlarni belgilaydi.
  Xodim boshqaruvchi faqat o'z vakolati doirasidagi lavozimni bera oladi.
- Mahsulot va xizmatlar, ombor kirim-chiqimi, kam qoldiq ogohlantirishi
- Sotuv, qarzga sotish, qarzni to'lash, bekor qilish
- Mijozlar va ularning qarzi, qarz limiti va muddati, hisob varaqasi
- Ulgurji narx (mijoz turiga qarab avtomatik)
- Qo'shimcha o'lchov birligi (masalan, 1 quti = 1.44 m²)
- Yetkazib beruvchilar va xarid: kirim tannarxni o'rtacha narx bo'yicha yangilaydi
- Mahsulot va mijoz qidiruvi
- To'lov turlari: naqd, karta, o'tkazma
- Kassa smenasi: naqd pul harakati faqat ochiq smenada, yopishda farq ko'rsatiladi
- Qisman qaytarish: avval qarz kamayadi, ortig'i mijozga qaytariladi
- Kunlik avtomatik zaxira nusxa (oxirgi 30 ta)
- Xarajatlar va dashboard (tushum, foyda, 14 kunlik grafik)

## Keyingi bosqichlar

2. Yetkazib berish va qismlab olib ketish, smeta, inventarizatsiya, chek chop etish, Excel eksport, xodimlar va ish haqi
3. Telegram bot, shtrix-kod, filiallar, o'zbek/rus tillari
4. Click / Payme, elektron hisob-faktura, AI yordamchi, talab prognozi
