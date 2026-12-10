import type { Metadata } from "next";
import ClientGallery from "../gallery/[publicId]/ClientGallery";
import { demoPhotos, demoStudio, demoTitle } from "@/lib/demo-gallery";

export const metadata: Metadata = {
  title: "Sample client gallery | Gallery",
  description: "Browse and download synthetic photographs in a sample Gallery client experience.",
};

export default function DemoGalleryPage() {
  return (
    <ClientGallery
      demo
      event={{ name: demoTitle, clientName: "Wedding celebration", date: "2026-11-22", expiryDate: null }}
      brandKit={{ studioName: demoStudio, logoUrl: null, primaryColor: "#985134", accentColor: "#e7bf88" }}
      photos={demoPhotos}
    />
  );
}
