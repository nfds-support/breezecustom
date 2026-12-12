import { describe, expect, it } from 'vitest';
import { SolutionsPage } from './solutionsPage';
import { defineSolutionsElements } from './index';

describe('solutions staff page', () => {
  it('registers the custom element once', () => {
    defineSolutionsElements();
    expect(customElements.get('solutions-page')).toBe(SolutionsPage);
  });

  it('explains that a destroyed Beanstalk host does not remove the solution', () => {
    const source = SolutionsPage.toString();
    expect(source).toContain('Elastic Beanstalk');
    expect(source).toContain('The solution remains');
  });
});
