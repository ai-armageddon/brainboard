/** Owner preferences for the images and text attached to a board's share links. */
export interface LinkPreview {
  title: string;
  description: string;
  theme: 'light' | 'dark';
  author: 'name' | 'photo' | 'none';
  cover: string;
}

export const DEFAULT_PREVIEW: LinkPreview = {
  title: '', description: '', theme: 'light', author: 'name', cover: '',
};
