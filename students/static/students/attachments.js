function mountAttachment(image) {
  const showError = () => {
    image.hidden = true;
    image.nextElementSibling.hidden = false;
  };
  image.addEventListener("error", showError, { once: true });
  if (image.complete && !image.naturalWidth) showError();
}
function mountPortfolioAttachments(main) { main.querySelectorAll(".pf-thumbnail img").forEach(mountAttachment); }
if (window.TalantWorkspace) window.TalantWorkspace.register(mountPortfolioAttachments);
else mountPortfolioAttachments(document);
document.addEventListener("talant:mount-attachments", event => {
  event.target.querySelectorAll(".pf-thumbnail img").forEach(mountAttachment);
});
