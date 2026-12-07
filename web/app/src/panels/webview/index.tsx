import { Globe } from "lucide-preact";
import { tr } from "../../i18n.ts";
import { definePanel } from "../../shell/panels.ts";
import { WebViewPanel, type WebViewParams } from "./WebViewPanel.tsx";
import "./webview.css";

definePanel<WebViewParams>({
  kind: "webview",
  title: (p) => p.title || (p.url ? tr("Web-Ansicht", "Web view") : tr("Web-Ansichten", "Web views")),
  icon: Globe,
  component: WebViewPanel,
  placement: "center",
  feature: "web-views",
  minimumWidth: 280,
  menu: { group: "gateway", order: 20, label: () => tr("Web-Ansicht", "Web view"), description: () => tr("PI WEB und andere Web-Oberflächen des Gateways", "PI WEB and other gateway web UIs") },
});
