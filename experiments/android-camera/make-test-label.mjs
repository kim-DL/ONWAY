// An offline virtual-camera target with a known label and a printed EAN-13 code.
import sharp from "sharp";

const output = process.argv[2];
if (!output) throw new Error("Pass the output PNG path.");
const code = "8801791000192";
const left = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const right = left.map(bits => bits.replace(/[01]/g, bit => bit === "1" ? "0" : "1"));
const parity = "LGLGGL"; // First EAN-13 digit 8.
const bars = "101" + [...code.slice(1, 7)].map((n, i) =>
  parity[i] === "L" ? left[n] : [...right[n]].reverse().join("")).join("")
  + "01010" + [...code.slice(7)].map(n => right[n]).join("") + "101";
const pattern = [...bars].map((bit, i) => bit === "1" ? `<rect x="${382 + 5 * i}" y="710" width="5" height="83"/>` : "").join("");
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="960">
  <rect width="1280" height="960" fill="#dddccf"/><rect x="125" y="90" width="1030" height="785" rx="36" stroke="#235e4e" stroke-width="12" fill="#fffdf3"/>
  <rect x="150" y="120" width="980" height="130" fill="#225749"/>
  <g font-family="Malgun Gothic,Noto Sans CJK KR,sans-serif"><text x="230" y="209" font-size="58" fill="white">급식길 시험 포장</text>
  <g fill="#151e20"><text x="320" y="370" font-size="75">별뜰 감자만두</text>
  <text x="340" y="476" font-size="55">내용량 750 g</text><text x="340" y="572" font-size="50">제조원 잎새식품</text>
  <text x="340" y="665" font-size="48">소비기한 2027.12.31</text>${pattern}
  <text x="427" y="836" font-size="36">${code}</text></g></g></svg>`;
await sharp(Buffer.from(svg)).png().toFile(output);
