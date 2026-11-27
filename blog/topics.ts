// Native fragment links preserve shareable filters and browser history. CSS also filters without JS.
const topics = [...document.querySelectorAll<HTMLAnchorElement>('.topic-filter a')];
function markTopic() {
  const current = topics.find(topic => topic.hash === location.hash) ?? topics[0];
  for (const topic of topics) {
    if (topic === current) topic.setAttribute('aria-current', 'true');
    else topic.removeAttribute('aria-current');
  }
}
markTopic();
window.addEventListener('hashchange', markTopic);
