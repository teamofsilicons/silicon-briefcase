/** The sidebar's icons: Kubai's line set, drawn solid (Anil, 2026-12-28). Each is imported alone, as the whole set is 1,600
 *  icons. Everywhere else a place keeps its Lucide icon (lib/app.config.ts). */
import Bot from "kubai-icons-react/line/icons/bot";
import BuildingOffice from "kubai-icons-react/line/icons/building-office";
import Clock from "kubai-icons-react/line/icons/clock";
import ContactRound from "kubai-icons-react/line/icons/contact-round";
import FolderOpen from "kubai-icons-react/line/icons/folder-open";
import Settings from "kubai-icons-react/line/icons/settings";
import Share2 from "kubai-icons-react/line/icons/share-2";
import Trash from "kubai-icons-react/line/icons/trash";

export const NAV_ICONS = { "/files": FolderOpen, "/shared": Share2, "/recent": Clock, "/contacts": ContactRound, "/organizations": BuildingOffice, "/silicons": Bot, "/bin": Trash, "/settings": Settings };
