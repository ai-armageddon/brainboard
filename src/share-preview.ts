import { DEFAULT_PREVIEW, type LinkPreview } from './link-preview';
import { api, session } from './net';
import './share-preview.css';

async function prepareIllustration(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Choose a JPEG, PNG or WebP image.');
  }
  const image = await createImageBitmap(file).catch(() => { throw new Error('Couldn’t read this image. Try another file.'); });
  try {
    const scale = Math.min(1, 1000 / image.width, 400 / image.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.9, 0.78, 0.62, 0.45, 0.3]) {
      const url = canvas.toDataURL('image/jpeg', quality);
      if (atob(url.split(',')[1]).length <= 200 * 1024) return url;
    }
    throw new Error('This image is too large. Try a smaller picture.');
  } finally { image.close(); }
}

export function createSharePreview(boardId: string, initial: LinkPreview = DEFAULT_PREVIEW) {
  const element = document.createElement('details');
  element.className = 'share-preview';
  element.innerHTML = `
    <summary>Link preview</summary>
    <form>
      <fieldset>
        <div class="preview-visual">
          <div class="preview-card">
            <div class="preview-frame">
              <img alt="Link preview for this board" hidden>
              <span role="status"></span>
            </div>
            <div class="preview-caption"><b></b><span></span></div>
          </div>
          <div class="preview-art-actions">
            <input type="file" accept="image/jpeg,image/png,image/webp" hidden>
            <button type="button" class="link-btn" data-upload>Upload illustration</button>
            <button type="button" class="link-btn" data-remove hidden>Remove</button>
          </div>
        </div>
        <div class="preview-fields">
          <label>Title<input name="title" maxlength="80" autocomplete="off"></label>
          <label>Description<textarea name="description" rows="2" maxlength="200" placeholder="Use the default invitation"></textarea></label>
          <label>Theme<select name="theme"><option value="light">Light</option><option value="dark">Dark</option></select></label>
          <label>Byline<select name="author"><option value="name">Name and initials</option><option value="photo">Name and profile picture</option><option value="none">Hidden</option></select></label>
        </div>
        <p class="preview-hint">Only open links and public boards show this preview. Restricted and PIN links keep board details private. Chat apps may keep a copy.</p>
        <div class="preview-actions">
          <button class="primary" type="submit">Save preview</button>
          <button class="link-btn" type="button" data-reset>Reset to defaults</button>
          <small role="status"></small>
        </div>
      </fieldset>
    </form>`;
  const form = element.querySelector('form')!;
  const fields = form.querySelector('fieldset')!;
  const title = form.querySelector<HTMLInputElement>('[name=title]')!;
  const description = form.querySelector('textarea')!;
  const theme = form.querySelector<HTMLSelectElement>('[name=theme]')!;
  const author = form.querySelector<HTMLSelectElement>('[name=author]')!;
  const file = form.querySelector<HTMLInputElement>('[type=file]')!;
  const upload = form.querySelector<HTMLButtonElement>('[data-upload]')!;
  const remove = form.querySelector<HTMLButtonElement>('[data-remove]')!;
  const status = form.querySelector('small')!;
  const image = form.querySelector('img')!;
  const message = form.querySelector('.preview-frame span')!;
  const caption = form.querySelector('.preview-caption')!;
  let cover = '';
  let imageUrl = '';
  let timer = 0;
  let request: AbortController | undefined;
  title.placeholder = session.boardName;

  function showCaption() {
    caption.querySelector('b')!.textContent = (title.value.trim() || session.boardName || 'Untitled board') + ' · Brainboard';
    caption.querySelector('span')!.textContent = description.value.trim();
  }

  function setValues(value: LinkPreview) {
    title.value = value.title;
    description.value = value.description;
    theme.value = value.theme;
    author.value = value.author;
    cover = value.cover;
    remove.hidden = !cover;
    upload.textContent = cover ? 'Replace illustration' : 'Upload illustration';
    showCaption();
  }
  function values(): LinkPreview {
    return {
      title: title.value.trim(), description: description.value.trim(), cover,
      theme: theme.value as LinkPreview['theme'], author: author.value as LinkPreview['author'],
    };
  }
  function cancelRender() {
    clearTimeout(timer);
    request?.abort();
  }
  function dispose() {
    cancelRender();
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = '';
    image.hidden = true;
    image.removeAttribute('src');
  }
  async function render() {
    if (!element.open || !element.isConnected) return;
    request = new AbortController();
    const { signal } = request;
    message.textContent = imageUrl ? '' : 'Loading preview…';
    try {
      const blob = await api.renderLinkPreview(boardId, values(), signal);
      if (signal.aborted) return;
      if (imageUrl) URL.revokeObjectURL(imageUrl);
      imageUrl = URL.createObjectURL(blob);
      image.src = imageUrl;
      image.hidden = false;
      message.textContent = '';
    } catch (err) {
      if (signal.aborted) return;
      image.hidden = true;
      message.textContent = (err as Error).message;
    }
  }
  function edited() {
    showCaption();
    cancelRender();
    status.textContent = 'Unsaved changes';
    timer = window.setTimeout(render, 300);
  }

  setValues(initial);
  element.addEventListener('toggle', () => { if (element.open) void render(); else dispose(); });
  element.addEventListener('keydown', e => { if (e.key !== 'Escape') e.stopPropagation(); });
  form.addEventListener('input', e => { if (e.target !== file) edited(); });
  form.querySelector('[data-reset]')!.addEventListener('click', () => {
    setValues(DEFAULT_PREVIEW);
    edited();
    status.textContent = 'Save to apply defaults';
  });
  upload.addEventListener('click', () => file.click());
  remove.addEventListener('click', () => { setValues({ ...values(), cover: '' }); edited(); });
  file.addEventListener('change', async () => {
    const picked = file.files?.[0];
    file.value = '';
    if (!picked) return;
    fields.disabled = true;
    status.textContent = 'Preparing image…';
    try {
      const compressed = await prepareIllustration(picked);
      if (!element.isConnected) return;
      setValues({ ...values(), cover: compressed });
      edited();
    } catch (err) {
      status.textContent = (err as Error).message;
    } finally { fields.disabled = false; }
  });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (fields.disabled || boardId !== session.boardId) return;
    fields.disabled = true;
    status.textContent = 'Saving…';
    cancelRender();
    try {
      const result = await api.saveLinkPreview(boardId, values());
      if (!element.isConnected) return;
      setValues(result.preview);
      status.textContent = 'Preview saved';
      void render();
    } catch (err) {
      status.textContent = (err as Error).message;
    } finally { fields.disabled = false; }
  });
  return { element, dispose };
}
