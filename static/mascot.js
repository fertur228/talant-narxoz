const poses = {
  'first-project': '/static/jobs/mascot/first-project.webp',
  resume: '/static/jobs/mascot/resume.webp',
  'retry-upload': '/static/jobs/mascot/retry-upload.webp',
  search: '/static/jobs/mascot/search.webp',
  welcome: '/static/jobs/mascot/welcome.webp',
  apply: '/static/jobs/mascot/apply.webp',
  empty: '/static/jobs/mascot/empty.webp',
};

export function mascotImage(pose) {
  if (!Object.hasOwn(poses, pose)) return '';
  return `<img class="tn-mascot-art" data-mascot="${pose}" src="${poses[pose]}" alt="" width="144" height="144" decoding="async" draggable="false">`;
}
