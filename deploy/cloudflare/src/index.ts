import { Container, getContainer } from "@cloudflare/containers";
import { containerEnvironment, forwardRequest, type AppConfig } from "./proxy";

interface Env extends AppConfig {
  TALANT: DurableObjectNamespace<TalantContainer>;
}

export class TalantContainer extends Container<Env> {
  defaultPort = 8000;
  sleepAfter = "5m";
  enableInternet = true;
  envVars = containerEnvironment(this.env);
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return forwardRequest(request, env, (upstream) =>
      getContainer(env.TALANT, "application-v1").fetch(upstream),
    );
  },
} satisfies ExportedHandler<Env>;
