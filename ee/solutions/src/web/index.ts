import { SolutionsHuduPage } from './huduPage';
import { SolutionsPage } from './solutionsPage';

export function defineSolutionsElements(): void {
  if (!customElements.get('solutions-page')) {
    customElements.define('solutions-page', SolutionsPage);
  }
  if (!customElements.get('solutions-hudu-page')) {
    customElements.define('solutions-hudu-page', SolutionsHuduPage);
  }
}

defineSolutionsElements();

export { SolutionsPage } from './solutionsPage';
export { SolutionsHuduPage } from './huduPage';
