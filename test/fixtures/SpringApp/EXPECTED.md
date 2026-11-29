# SpringApp: expected effective configuration

Input: active profile `dev`, the `SpringApp (launch)` Java configuration of `test/fixtures/.vscode/launch.json`
(`env` `LAUNCH_MODE=env` and `LAUNCH_ENVONLY=from-env`, `vmArgs` `-Dlaunch.mode=sys`, `args` `--launch.mode=cli`), OS
environment `SPRING_APP_GREETING=from-env` and `MYAPP_FIRSTNAME=env-first`. `application.yml` declares
`spring.profiles.include: cache` and `spring.profiles.group.dev: db`; included profiles are listed before the selected
ones, so the active list is `cache, dev, db`. Without a selection the list is `cache, default`.

Each row is the value Spring Boot's actuator `/env/{key}` reports and the property source that wins.
"Reference" names the Spring Boot reference documentation section ("Core Features", Externalized
Configuration) that justifies the ordering.

| Key | Value | Winning source | Why |
|-----|-------|----------------|-----|
| `server.port` | `8081` | `src/main/resources/application.yml` (document 2, `on-profile: dev`) | A profile-gated document later in the file beats the base document (Profile Specific Files / Multi-Document Files). No other file sets the key. |
| `feature.flag` | `file-config` | `config/application.yml` | Documented order: 1 packaged `application.*`, 2 packaged profile-specific, 3 outside-jar `application.*`, 4 outside-jar profile-specific; later wins. `./config/application.yml` (3) beats the packaged `application-dev.yml` and `application-db.properties` (2). Among the lower layers: base < gated document < `application-dev.yml` < `application-db.properties`, because profile files beat every base file of their location group and `db` (from the group) is listed after `dev`. |
| `feature.tier` | `props` | `src/main/resources/application.properties` | A gated document keeps its place inside `application.yml`, so it ranks below every later file of the location. `application.properties` is loaded after `application.yml` (properties win over YAML), so it beats the gated `gated` value. |
| `db.pool` | `10` | `src/main/resources/application-db.properties` | Profile-specific files beat the base `application.properties` (`1`) of the same location. The group member `db` is active. |
| `my-app.first-name` | `env-first` | OS environment `MYAPP_FIRSTNAME` | Relaxed binding: the env form of `my-app.first-name` drops the dashes (`SystemEnvironmentPropertyMapper`, "Binding from Environment Variables"). OS environment variables beat config files. Without it, `my-app.firstName` in `application.properties` (`props-first`) beats the YAML `yaml-first`, because camelCase and kebab-case are the same property. |
| `spring.app.greeting` | `from-env` | OS environment `SPRING_APP_GREETING` | OS environment variables beat config files; `SPRING_APP_GREETING` is the env form of `spring.app.greeting`. |
| `my-app.banner` | `spring-app-banner` | `src/main/resources/application.yml` | The placeholder `${spring.application.name}` resolves against the merged environment. |
| `config.origin` | `file-config` | `config/application.yml` | Only source. |
| `bootstrap.only` | `from-bootstrap` | `src/main/resources/bootstrap.yml` | Only source; the Spring Cloud bootstrap context is the parent of the application context. |
| `spring.application.name` | `spring-app` | `src/main/resources/application.yml` | Only source. |
| `cache.ttl` | `60` | `src/main/resources/application-cache.properties` | Only source; the profile is active through `spring.profiles.include` (`Profiles` puts included profiles before `spring.profiles.active`). |
| `launch.mode` | `cli` | Command line of `SpringApp (launch)` | The same property set in the launch `env` (`env`), `vmArgs` (`sys`) and `args` (`cli`): command-line arguments beat system properties, which beat OS and launch environment variables ("Externalized Configuration" order of property sources). |
| `launch.envonly` | `from-env` | Launch `env` of `SpringApp (launch)` | Only source; `LAUNCH_ENVONLY` is the env form of `launch.envonly`. |

## Sources

- Spring Boot reference, "Externalized Configuration" (order of property sources, config data files,
  profile-specific files, multi-document files, profile groups, placeholders, binding from environment variables).
- spring-boot `core/spring-boot/src/main/java/org/springframework/boot/context/config/`:
  `ConfigDataEnvironment.DEFAULT_SEARCH_LOCATIONS`, `StandardConfigDataLocationResolver`,
  `ConfigDataEnvironmentContributor.moveProfileSpecific`, `ConfigDataEnvironmentContributors`
  (details cited in `test/unit/springConfigData.test.ts`).
- `org.springframework.boot.context.properties.source.SystemEnvironmentPropertyMapper`
  and `org.springframework.boot.context.config.Profiles` (group expansion adds members after their group name).
