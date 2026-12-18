// This query is a navigation preference. Every return address is defined here.
export function jobsRequested(search = location.search) {
  return new URLSearchParams(search).get('next') === 'jobs';
}

export function withJobs(path, jobs) {
  return jobs ? path + (path.includes('?') ? '&' : '?') + 'next=jobs' : path;
}

export function homeFor(role, jobs = false, companyChoice = false) {
  if (role === 'student') return jobs ? '/jobs/' : '/students/profile/';
  if (role === 'company') return '/jobs/company/';
  if (role === 'university') return '/students/catalog/';
  return withJobs(companyChoice ? '/accounts/join/?role=company' : '/accounts/join/', jobs);
}
