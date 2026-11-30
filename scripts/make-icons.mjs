// Makes the app icons (PWA, iPhone home screen) from src/app/icon.svg. Run: node scripts/make-icons.mjs
// The phone sits on a solid square with room around it, so iOS (no transparency) and Android
// "maskable" crops (the middle 80% circle) both keep the whole phone.
import { readFileSync, mkdirSync } from "node:fs";
import sharp from "sharp";

const svg = readFileSync("src/app/icon.svg", "utf8");
const inner = svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
const square = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-35 -32 310 310"><rect x="-35" y="-32" width="310" height="310" fill="#f3f3f2"/>${inner}</svg>`;

mkdirSync("public/icons", { recursive: true });
for (const [name, size] of [["icon-192.png", 192], ["icon-512.png", 512], ["apple-touch-icon.png", 180]]) {
  await sharp(Buffer.from(square), { density: 300 }).resize(size, size).png().toFile(`public/icons/${name}`);
}
console.log("icons written to public/icons");
