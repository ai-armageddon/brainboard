import { cropPhoto, type Crop } from './photo-crop';
import { JPEG_PREFIX, PICTURE_BYTES, PICTURE_PRESETS, PICTURE_SIZE, validPicture } from './profile-picture';

export function avatarFace(name: string, picture = '') {
  const preset = PICTURE_PRESETS.find(p => p.id === picture);
  if (preset) return `<span class="preset-face" aria-hidden="true">${preset.face}</span>`;
  if (picture.startsWith(JPEG_PREFIX) && validPicture(picture)) return `<img class="profile-photo" src="${picture}" alt="" draggable="false">`;
  const initials = name.trim().split(/\s+/).slice(0, 2).map(w => Array.from(w)[0] ?? '').join('').toUpperCase() || '?';
  return initials.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
}

export function picturePicker(picture: string) {
  const options = [{ id: '', label: 'Initials' }, ...PICTURE_PRESETS];
  return `<fieldset class="picture-picker"><legend>Profile picture</legend>
    <div class="picture-preview"><span class="avatar" data-preview></span>
    <button type="button" class="link-btn" data-upload>Upload photo</button>
    <button type="button" class="link-btn" data-adjust hidden>Adjust</button>
    <input type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" hidden></div>
    <div class="picture-options">${options.map(p => `<label title="${p.label}">
      <input type="radio" name="picture" value="${p.id}" aria-label="${p.label}" ${picture === p.id ? 'checked' : ''}>
      <span>${p.id ? avatarFace('', p.id) : 'Aa'}</span></label>`).join('')}</div>
    <small role="status"></small></fieldset>`;
}

async function readPhoto(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'].includes(file.type)) {
    throw new Error('Choose a JPEG, PNG, WebP, GIF or AVIF image.');
  }
  if (file.size > 32 * 1024 * 1024) throw new Error('Choose an image smaller than 32 MiB.');
  try { return await createImageBitmap(file); }
  catch { throw new Error('Couldn’t read this image. Try another photo.'); }
}

function compressPhoto(img: ImageBitmap, { x, y, size: crop }: Crop) {
  const size = Math.max(1, Math.min(PICTURE_SIZE, Math.round(crop)));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  // The JPEG travels to other people. Exclude the corners hidden by the round preview.
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2, 0, 2 * Math.PI);
  ctx.clip();
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, x - crop / 2, y - crop / 2, crop, crop, 0, 0, size, size);
  for (const quality of [0.84, 0.7, 0.55, 0.4, 0.25]) {
    const photo = canvas.toDataURL('image/jpeg', quality);
    if (validPicture(photo) && atob(photo.slice(JPEG_PREFIX.length)).length <= PICTURE_BYTES) return photo;
  }
  throw new Error('Couldn’t make this photo small enough. Try another image.');
}

export function bindPicturePicker(form: HTMLFormElement, initial: string, fallbackName: string, fallbackColor: string) {
  let picture = initial;
  let revision = 0;
  let draft: { image: File; crop: Crop } | undefined;
  const adjust = form.querySelector<HTMLButtonElement>('[data-adjust]')!;
  const name = form.elements.namedItem('name') as HTMLInputElement;
  const file = form.querySelector<HTMLInputElement>('input[type=file]')!;
  const preview = form.querySelector<HTMLElement>('[data-preview]')!;
  const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
  const status = form.querySelector<HTMLElement>('[role=status]')!;
  const refresh = () => {
    adjust.hidden = !draft;
    preview.innerHTML = avatarFace(name.value || fallbackName, picture);
    preview.style.setProperty('--c', form.querySelector<HTMLInputElement>('[name=color]:checked')?.value || fallbackColor);
  };
  refresh();
  form.addEventListener('input', e => {
    const input = e.target as HTMLInputElement;
    if (input.name === 'picture') {
      revision++;
      draft = undefined;
      submit.disabled = false;
      status.textContent = '';
      picture = input.value;
    }
    if (input.name) refresh();
  });
  form.querySelector('[data-upload]')!.addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const image = file.files?.[0];
    file.value = '';
    if (image) void edit(image);
  });
  adjust.addEventListener('click', () => {
    if (draft) void edit(draft.image, draft.crop);
  });

  async function edit(image: File, previous?: Crop) {
    const current = ++revision;
    submit.disabled = true;
    status.textContent = 'Preparing photo…';
    let bitmap: ImageBitmap | undefined;
    try {
      bitmap = await readPhoto(image);
      if (revision !== current || !form.isConnected || form.closest('[hidden]')) return;
      status.textContent = '';
      const crop = await cropPhoto(bitmap, previous);
      if (!crop || revision !== current || !form.isConnected) return;
      picture = compressPhoto(bitmap, crop);
      draft = { image, crop };
      const checked = form.querySelector<HTMLInputElement>('[name=picture]:checked');
      if (checked) checked.checked = false;
      refresh();
    } catch (err) {
      if (revision === current) status.textContent = (err as Error).message;
    } finally {
      bitmap?.close();
      if (revision === current) submit.disabled = false;
    }
  }
  return () => picture;
}
