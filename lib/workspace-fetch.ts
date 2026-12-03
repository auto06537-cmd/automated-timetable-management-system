// โมดูลนี้เรียก API พร้อม session และ workspace ปัจจุบัน.
// เรียก API ภายในพร้อมแนบข้อมูล session และบริบท workspace
export async function workspaceFetch(url: string, init?: RequestInit) {
  // แนบข้อมูล workspace ปัจจุบันให้กับ request ที่ส่งจากหน้าเว็บ.
  const workspace = document.querySelector<HTMLElement>("[data-timetable-workspace]")?.dataset;
  const headers = new Headers(init?.headers);
  if (workspace?.timetableWorkspace) {
    headers.set("x-timetable-workspace", workspace.timetableWorkspace);
    if (workspace.timetableTerm) headers.set("x-timetable-term", workspace.timetableTerm);
  }
  const response = await fetch(url, { ...init, headers, cache: "no-store" });
  if (response.headers.get("x-timetable-workspace-mismatch") === "1") {
    window.location.reload();
    throw new Error("Workspace changed");
  }
  return response;
}
