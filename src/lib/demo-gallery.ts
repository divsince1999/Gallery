// Fixed, synthetic assets only. Never populate this fixture from gallery data.
export const demoGalleryPath = "/demo";
export const demoStudio = "Kesar Studio";
export const demoTitle = "Aarav & Meera";
export const demoCover = "/demo-gallery/courtyard.jpg";

export const demoPhotos = ["courtyard", "ceremony", "flowers", "reception"].map((id) => ({
  id,
  fileName: `${id}.jpg`,
  hasThumbnail: true,
  hasPreview: true,
}));
