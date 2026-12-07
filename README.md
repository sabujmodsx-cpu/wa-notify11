# WA Notify — নিজের হোয়াটসঅ্যাপ নোটিফিকেশন সার্ভার

OTP (লগইন/পাসওয়ার্ড রিসেট), পারচেস, সাবস্ক্রিপশন শুরু/রিমাইন্ডার/মেয়াদ শেষ/রিনিউ — সব হোয়াটসঅ্যাপে। অ্যাডমিন প্যানেল: `/admin`।

⚠️ এটা Baileys (আনঅফিসিয়াল) ব্যবহার করে। হোয়াটসঅ্যাপ নম্বর ব্যান হতে পারে। তাই ওটিপির জন্য ইমেইল ব্যাকআপ রাখো:
OTP API `502` দিলে (`fallback: "email"`) তোমার সাইট ইমেইলে OTP পাঠাবে।
ভার্চুয়াল নম্বর ব্যবহার করলে ঝুঁকি আরও বেশি। প্রোডাকশনে আলাদা ফিজিক্যাল সিম ভালো।

## লোকালি চালানো
```
cp .env.example .env     # ভ্যালুগুলো বদলাও
npm install
npm start
```
`http://localhost:3000/admin` → পাসওয়ার্ড দিয়ে লগইন → QR স্ক্যান করো।

## GitHub → Render (Docker)
1. GitHub-এ নতুন প্রাইভেট রিপো বানিয়ে এই ফাইলগুলো আপলোড করো (`.env` আপলোড করবে না)।
2. render.com → New → Web Service → রিপো সিলেক্ট → Runtime: Docker।
3. Environment Variables: `ADMIN_PASSWORD`, `API_KEY`, `DEFAULT_COUNTRY_CODE`।
4. **Disk** যোগ করো (Mount path `/data`) — না হলে রিস্টার্টে হোয়াটসঅ্যাপ সেশন হারাবে, আবার QR স্ক্যান করতে হবে। ফ্রি প্ল্যানে ডিস্ক/সবসময়-অন নেই, তাই সত্যিকারের ইউজারের জন্য পেইড প্ল্যান বা নিজের VPS লাগবে।

## API (সব রিকোয়েস্টে হেডার `x-api-key: <API_KEY>`)
| Endpoint | Body |
|---|---|
| POST `/api/otp/send` | `{"phone":"+8801...","purpose":"login"}` বা `"reset"` |
| POST `/api/otp/verify` | `{"phone":"...","code":"123456","purpose":"login"}` → `{valid:true}` |
| POST `/api/notify/purchase` | `{"phone","name","item","amount","url"}` |
| POST `/api/subscription` | `{"phone","name","plan","endsAt":"2026-12-31","url"}` (নতুন বা রিনিউ) |
| POST `/api/send` | `{"phone","text"}` |

রিমাইন্ডার প্রতি ঘণ্টায় চেক হয়: মেয়াদ শেষের ৭ দিন আগে, ১ দিন আগে, এবং শেষ হলে।

উদাহরণ:
```
curl -X POST https://YOUR-APP.onrender.com/api/otp/send \
 -H "x-api-key: YOUR_KEY" -H "Content-Type: application/json" \
 -d '{"phone":"+8801XXXXXXXXX","purpose":"login"}'
```
**সতর্কতা:** API key শুধু তোমার সার্ভারে রাখো, ব্রাউজার/অ্যাপের কোডে কখনো না। ইউজারের ব্রাউজার → তোমার মেইন সার্ভার → এই সার্ভিস।
