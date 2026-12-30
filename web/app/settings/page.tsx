import SettingsClient from "@/app/settings/SettingsClient";
import { SETTINGS_PAGE } from "@/lib/sdui/descriptors/settings-page";

export default function SettingsPage() {
  return <SettingsClient descriptor={SETTINGS_PAGE} />;
}
