import { describe, it, expect } from 'vitest';
import {
  parsePropertyName,
  yamlKeyToSegments,
  canonicalKey,
  envVarForms,
  envVarSegments,
  SpringKeyRegistry,
} from '../../src/spring/springKeys';

/** Validates Spring relaxed binding: every spelling of a property maps to one identity and one display key. */
describe('relaxed binding', () => {
  /** parsePropertyName splits on dots and indexes; expected raw segments. */
  it('parsePropertyName splits dotted names and [n] indexes — a.b[0].c becomes [a,b,0,c]', () => {
    expect(parsePropertyName('a.b[0].c')).toEqual(['a', 'b', '0', 'c']);
    expect(parsePropertyName('list[10]')).toEqual(['list', '10']);
  });

  /** A bracketed non-numeric key is one segment even when it contains dots. */
  it('parsePropertyName keeps a bracketed map key whole — map[a.b].x becomes [map,a.b,x]', () => {
    expect(parsePropertyName('map[a.b].x')).toEqual(['map', 'a.b', 'x']);
  });

  /** A dotted YAML key nested under a ':'-joined parent resolves to the same segments as the properties form. */
  it('yamlKeyToSegments splits dots inside a YAML key — spring:datasource.url becomes [spring,datasource,url]', () => {
    expect(yamlKeyToSegments('spring:datasource.url')).toEqual(['spring', 'datasource', 'url']);
  });

  /** camelCase, dashed and underscored spellings share one canonical key. */
  it('canonicalKey treats myApp.firstName, my-app.first-name and my_app.first_name as equal', () => {
    const forms = ['myApp.firstName', 'my-app.first-name', 'my_app.first_name'].map((n) => canonicalKey(parsePropertyName(n)));
    expect(forms).toEqual(['myapp:firstname', 'myapp:firstname', 'myapp:firstname']);
  });

  /** Env var forms: modern drops dashes (Spring SystemEnvironmentPropertyMapper: my-app.first-name is MYAPP_FIRSTNAME), legacy turns them into underscores; camelCase equals dashed. */
  it('envVarForms gives modern and legacy env names — [my-app,first-name] gives MYAPP_FIRSTNAME and MY_APP_FIRST_NAME', () => {
    expect(envVarForms(['my-app', 'first-name'])).toEqual(['MYAPP_FIRSTNAME', 'MY_APP_FIRST_NAME']);
    expect(envVarForms(['myApp', 'firstName'])).toEqual(['MYAPP_FIRSTNAME', 'MY_APP_FIRST_NAME']);
    expect(envVarForms(['my', 'list', '0', 'name'])).toContain('MY_LIST_0_NAME');
  });

  /** The fallback env split lower-cases and keeps digit segments as indexes. */
  it('envVarSegments splits on underscores — MY_LIST_0_NAME becomes [my,list,0,name]', () => {
    expect(envVarSegments('MY_LIST_0_NAME')).toEqual(['my', 'list', '0', 'name']);
  });

  /** The registry hands out the first-seen display key and matches env vars against registered keys. */
  it('SpringKeyRegistry unifies forms under the first display key and matches env vars', () => {
    const reg = new SpringKeyRegistry();
    expect(reg.register(['my-app', 'first-name'])).toBe('my-app:first-name');
    expect(reg.register(['myApp', 'firstName'])).toBe('my-app:first-name');
    expect(reg.envVarKey('MYAPP_FIRSTNAME')).toBe('my-app:first-name');
    expect(reg.envVarKey('my_app_first_name')).toBe('my-app:first-name');
    expect(reg.matchEnvVar('NOPE')).toBeUndefined();
    expect(reg.envVarKey('OTHER_THING')).toBe('other:thing');
    expect(reg.sharesTopLevel('MY_APP_X')).toBe(true);
    expect(reg.sharesTopLevel('PATH')).toBe(false);
    expect(reg.lookup('my-app.first-name')).toBe('my-app:first-name');
    expect(reg.lookup('MYAPP_FIRSTNAME')).toBe('my-app:first-name');
    expect(reg.lookup('unknown.key')).toBeUndefined();
  });
});
