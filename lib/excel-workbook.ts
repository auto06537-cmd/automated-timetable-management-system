// โมดูลนี้อ่าน workbook ที่อัปโหลด.
import * as XLSX from "xlsx";
import { maxImportBytes, maxImportRows, type ImportRow } from "./excel-import-contract";

// อ่านไฟล์ Excel ที่อัปโหลดและดึงชีตกับแถวข้อมูลนำเข้า
export async function readImportWorkbook(file: File) {
  if (!/\.(xlsx|xls|csv)$/i.test(file.name)) throw new Error("รองรับเฉพาะ .xlsx, .xls และ .csv");
  if (file.size > maxImportBytes) throw new Error("ไฟล์ต้องไม่เกิน 5 MiB");
  const book = XLSX.read(await file.arrayBuffer(), { type: "array", sheetRows: maxImportRows + 2, raw: /\.csv$/i.test(file.name) });
  if (book.SheetNames.length !== 1) throw new Error("ใช้ไฟล์ที่มีชีตข้อมูลเดียวต่อประเภท");
  const sheet = book.SheetNames[0];
  const data = book.Sheets[sheet];
  const rangeRef = data?.["!ref"];
  if (!rangeRef) throw new Error("ไม่พบข้อมูลในชีต");
  const range = XLSX.utils.decode_range(rangeRef);
  if (range.s.r !== 0 || range.e.c >= 20 || range.e.r > maxImportRows || data["!fullref"] && XLSX.utils.decode_range(data["!fullref"]).e.r > maxImportRows) {
    throw new Error(`หัวตารางต้องอยู่แถวแรกและมีข้อมูลไม่เกิน ${maxImportRows} แถว`);
  }
  // ดึงค่าข้อความจากเซลล์ workbook และจัดการกรณีเซลล์ว่าง.
  function text(row: number, col: number) {
    const address = XLSX.utils.encode_cell({ r: row, c: col });
    const cell = data[address] as XLSX.CellObject | undefined;
    if (cell?.f || cell?.F || typeof cell?.v === "string" && /^\s*=/.test(cell.v)) {
      throw new Error(`ชีต ${sheet} ช่อง ${address}: กรุณาแทนสูตรด้วยค่า`);
    }
    if (cell?.t === "e") throw new Error(`ชีต ${sheet} ช่อง ${address}: ค่าในเซลล์ไม่ถูกต้อง`);
    if (cell?.v === undefined) return "";
    return (typeof cell.v === "string" ? cell.v : XLSX.utils.format_cell(cell)).trim();
  }
  const headers = Array.from({ length: range.e.c + 1 }, (_, col) => text(0, col));
  if (new Set(headers).size !== headers.length) throw new Error(`ชีต ${sheet} แถว 1: หัวคอลัมน์ซ้ำกัน`);
  const rows: ImportRow[] = [];
  for (let row = 1; row <= range.e.r; row++) {
    const values = Object.fromEntries(headers.map((header, col) => [header, text(row, col)]));
    if (Object.values(values).some(Boolean)) rows.push({ row: row + 1, values });
  }
  return { sheet, headers, rows };
}
