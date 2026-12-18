// A vacancy with an empty override follows later edits to its employer's profile.
export function mountEmployerAbout(field, {description = "", override = ""} = {}) {
  const original = override || "";
  let inherited = description || "";
  let custom = original;

  function refresh() {
    custom = original;
    field.value = custom || inherited;
  }

  function setDescription(text) {
    inherited = text || "";
    if (!custom) field.value = inherited;
  }

  field.addEventListener("input", () => {
    const value = field.value.trim();
    custom = value === inherited.trim() ? "" : value;
  });
  field.addEventListener("blur", () => {
    if (!custom) field.value = inherited;
  });
  field.form.addEventListener("formdata", event => {
    event.formData.set(field.name, custom);
  });
  refresh();
  return {value: () => custom, setDescription, refresh};
}
