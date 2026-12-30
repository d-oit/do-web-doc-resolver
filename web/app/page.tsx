import HomeClient from "@/app/HomeClient";
import { HOME_PAGE } from "@/lib/sdui/descriptors/home-page";

export default function Page() {
  return <HomeClient descriptor={HOME_PAGE} />;
}
