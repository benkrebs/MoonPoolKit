import { FolderTree } from "lucide-preact";
import { activeDir } from "../../state/store.ts";
import { tr } from "../../i18n.ts";
import { baseName } from "../../lib/filesPath.ts";
import type { FilesParams } from "../../shell/actions.ts";
import { definePanel } from "../../shell/panels.ts";
import { FilesPanel } from "./FilesPanel.tsx";
import "./files.css";

definePanel<FilesParams>({
  kind: "files",
  title: (p) => {
    const dir = p.follow ? activeDir.value : (p.path ?? activeDir.value);
    return dir && dir !== "~" ? baseName(dir) : tr("Dateien", "Files");
  },
  icon: FolderTree,
  component: FilesPanel,
  placement: "right",
  minimumWidth: 240,
  initialWidth: 360,
  menu: { group: "work", order: 20, label: () => tr("Dateien", "Files"), description: () => tr("Datei-Browser mit Git-Status, Upload und Baumansicht", "File browser with Git status, upload and tree view") },
  defaults: () => ({ follow: true }),
});
