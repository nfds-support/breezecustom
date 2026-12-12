import { SolutionsPage } from './solutionsPage';

export function defineSolutionsElements(): void {
  if (!customElements.get('solutions-page')) {
    customElements.define('solutions-page', SolutionsPage);
  }
}

defineSolutionsElements();

export { SolutionsPage } from './solutionsPage';
