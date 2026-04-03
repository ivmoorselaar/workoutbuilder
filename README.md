# Garmin Workout Builder ⌚

Maak en download gestructureerde workouts als `.FIT` bestand voor je Garmin Forerunner 255.

## 🚀 Live app

De app draait automatisch op GitHub Pages na elke push naar `main`.

## 📦 Lokaal draaien

```bash
npm install
npm run dev
```

Open dan [http://localhost:5173](http://localhost:5173)

## ⚙️ Configuratie

In `vite.config.js` staat de `base` instelling. Verander dit naar de naam van jouw repo:

```js
base: '/jouw-repo-naam/',
```

## 📥 Workout op je horloge zetten

1. Download het `.FIT` bestand via de app
2. Sluit je Forerunner 255 aan via USB
3. Kopieer het bestand naar `GARMIN/NewFiles`
4. Ontkoppel USB — het horloge verplaatst het automatisch
5. Op je horloge: **Training → Workouts**
