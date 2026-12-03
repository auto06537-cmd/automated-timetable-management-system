-- Migration 0007_admin_workspace_selection: ปรับ schema SQLite ตามลำดับการเปลี่ยนแปลงของระบบ.
ALTER TABLE "Workspace" ADD COLUMN "adminOwnerId" INTEGER REFERENCES "Admin"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AdminSession" ADD COLUMN "activeWorkspaceId" INTEGER REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
