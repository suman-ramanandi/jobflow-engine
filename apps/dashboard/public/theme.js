// Apply the saved theme before first paint to avoid a flash.
(function () {
  var saved = localStorage.getItem('jobflow.theme');
  var dark = saved ? saved === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  if (dark) document.documentElement.classList.add('dark');
})();
