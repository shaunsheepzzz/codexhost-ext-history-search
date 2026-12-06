import { mountHistorySearch } from "../shared/search-ui.mjs";

export async function mount(root, api) {
  return mountHistorySearch(root, api, { compact: false });
}
