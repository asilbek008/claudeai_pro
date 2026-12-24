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
Ma'lumotlar `data/erp.db` faylida saqlanadi (gitga qo'shilmaydi) — undan zaxira nusxa oling.

Tizim hozircha shu kompyuterda ishlashga mo'ljallangan. Internetga chiqarishdan oldin
HTTPS va kirishga urinishlarni cheklash qo'shilishi shart.

## Tayyor (1-bosqich)

- Bitta super admin va lavozimlar (Administrator, Menejer, Kassir, Sotuvchi, Omborchi, Buxgalter).
  Super admin yangi lavozim qo'shadi va har biriga ruxsatlarni belgilaydi.
  Xodim boshqaruvchi faqat o'z vakolati doirasidagi lavozimni bera oladi.
- Mahsulot va xizmatlar, ombor kirim-chiqimi, kam qoldiq ogohlantirishi
- Sotuv, qarzga sotish, qarzni to'lash, bekor qilish
- Mijozlar va ularning qarzi
- Xarajatlar va dashboard (tushum, foyda, 14 kunlik grafik)

## Keyingi bosqichlar

2. Yetkazib beruvchilar va xaridlar, xodimlar va ish haqi, Excel eksport, chek chop etish
3. Telegram bot, shtrix-kod, filiallar, o'zbek/rus tillari
4. Click / Payme, elektron hisob-faktura, AI yordamchi, talab prognozi
