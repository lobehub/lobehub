import { describe, expect, it } from 'vitest';

import { crawUrlRules } from '../urlRules';

describe('urlRules', () => {
  it('should have valid rule structure for each rule', () => {
    crawUrlRules.forEach((rule) => {
      expect(rule).toHaveProperty('urlPattern');
      expect(typeof rule.urlPattern).toBe('string');
      expect(rule.urlPattern.length).toBeGreaterThan(0);

      if (rule.impls) {
        expect(Array.isArray(rule.impls)).toBe(true);
        expect(rule.impls.length).toBeGreaterThan(0);
      }

      if (rule.filterOptions) {
        expect(typeof rule.filterOptions).toBe('object');
      }

      if (rule.urlTransform) {
        expect(typeof rule.urlTransform).toBe('string');
        expect(rule.urlTransform.length).toBeGreaterThan(0);
      }
    });
  });

  describe('URL pattern validation', () => {
    it('should have valid regex patterns that can be compiled', () => {
      crawUrlRules.forEach((rule, index) => {
        expect(() => {
          new RegExp(rule.urlPattern);
        }).not.toThrow(`Rule at index ${index} should have valid regex pattern`);
      });
    });
  });

  describe('impl validation', () => {
    const validImpls = ['naive', 'jina', 'browserless', 'search1api', 'exa', 'firecrawl', 'tavily'];

    it('should only use valid crawler implementations', () => {
      crawUrlRules.forEach((rule) => {
        if (rule.impls) {
          rule.impls.forEach((impl) => {
            expect(validImpls).toContain(impl);
          });
        }
      });
    });
  });

  describe('filter options validation', () => {
    it('should have valid filter options structure', () => {
      crawUrlRules.forEach((rule) => {
        if (rule.filterOptions) {
          const { filterOptions } = rule;

          if ('enableReadability' in filterOptions) {
            expect(typeof filterOptions.enableReadability).toBe('boolean');
          }

          if ('pureText' in filterOptions) {
            expect(typeof filterOptions.pureText).toBe('boolean');
          }
        }
      });
    });
  });

  describe('URL transformation validation', () => {
    it('should have valid URL transformation templates', () => {
      crawUrlRules.forEach((rule) => {
        if (rule.urlTransform) {
          // Check if URL transform contains placeholder groups
          expect(rule.urlTransform).toMatch(/\$\d+/);

          // Check if it's a valid URL format
          expect(rule.urlTransform).toMatch(/^https?:\/\//);
        }
      });
    });
  });
});
