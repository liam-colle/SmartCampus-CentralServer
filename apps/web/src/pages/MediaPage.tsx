import { MediaBrowser } from "@/components/MediaBrowser";
import { PageHeader } from "@/components/PageHeader";
import { t } from "@/i18n";

/** Every image and video the Faculty screens can show, in one place. Picking happens where they are used. */
export function MediaPage() {
  return (
    <div>
      <PageHeader title={t("Media library")} description={t("Upload, rename, move, replace and delete the images and videos used on the Faculty screens.")} />
      <MediaBrowser mode="manage" />
    </div>
  );
}
