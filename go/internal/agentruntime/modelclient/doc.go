// Package modelclient sends the model requests of the engine. What a request looks
// like is decided by pkg/modelruntime. This package finds the key, keeps the
// connections, downloads images and does the retries the TypeScript runtime
// did inside one ModelRuntime.chat call. Retries of a whole call are the
// engine's.
//
// # Credentials
//
// Credential.sealed is the text KeyVaultsGateKeeper.encrypt makes of a JSON
// object with these fields. All are strings and all may be left out:
//
//	apiKey                 the key, or several separated by commas. For Vertex
//	                       AI the JSON of a service account
//	baseURL                an address the user typed. It replaces the baseURL of
//	                       options_json without the white space around it, and all
//	                       requests of the route are guarded against private addresses
//	baseURLOrAccountID     the same for Cloudflare, or the id of an account
//	githubToken            the GitHub token behind Copilot, from an OAuth login
//	                       or else a personal access token
//	copilotToken           a Copilot token of an earlier login
//	copilotTokenExpiresAt  when it expires, in milliseconds
//	awsAccessKeyId, awsSecretAccessKey, awsSessionToken
//
// Addresses the deployment configured belong in options_json. They are not
// guarded.
//
// ChatGPT and SuperGrok rotate their tokens. For them sealed stays empty and
// provider_row_id is the "_id" of the row in ai_providers. This package reads
// and writes the oauth fields of its key vault itself.
//
// # Routes
//
// api_type is a name RouterRuntime uses: "azureopenai" for the provider azure,
// "azure" for azureai, otherwise the runtime's id. provider.APITypeOf lists the
// exceptions. options_json holds the options of the runtime: baseURL,
// defaultHeaders, modelIdMapping, sdkType, maxRetries, region, project,
// location, chatgptAccountId and the like.
//
// With deploymentCredential set the key is the deployment's own. For Vertex AI it
// may then be any credentials Google knows, or empty for the ones around this
// process. A user's route must never carry it.
//
// rewrites_json may hold metadataUserId (a string, or null to remove the id)
// and bodyDefaults. Any other key is refused.
//
// # Model gateway
//
// A route with billed set goes to POST {gateway}/internal/llm/{protocol} with
// the body the vendor would get. protocol is messages, chat-completions,
// responses, generate-content, bedrock-invoke, ollama-chat or cloudflare-run.
// Google and Bedrock say in the address whether to stream, so it is in
// Agent-Runtime-Upstream-Url. The request has the vendor's own headers, without
// credentials, and:
//
//	Authorization                Bearer and the service key
//	Agent-Runtime-Turn-Id                 the turn, which is the operation
//	Agent-Runtime-Llm-Call-Id             one attempt to call a model
//	Agent-Runtime-Step                    the step of the turn, from 1
//	Agent-Runtime-Trigger                 what the legacy metadata.trigger said:
//	                             context_compression for a summary, agent_share
//	                             for a visitor, otherwise the turn's trigger
//	Agent-Runtime-Estimated-Input-Tokens  tokens of messages and tools
//	Agent-Runtime-Route-Revision          revision of the route the body was built for
//	Agent-Runtime-Router-Id, Agent-Runtime-Channel-Id
//	Agent-Runtime-Model                   the model of the route
//	Agent-Runtime-Upstream-Url            the vendor's address the body was built for
//
// The gateway answers with the status, headers and body of the vendor. It adds
// Agent-Runtime-Gateway only to an answer of its own, and must remove that header from
// what a vendor says:
//
//   - 409 with "Agent-Runtime-Gateway: route" and {"route": ModelRoute}, in protobuf's
//     JSON form, when the body has to be built for another channel. The request
//     comes again with the same Agent-Runtime-Llm-Call-Id, and the rest of the turn uses
//     that route. Nothing may have been charged. There may be one such answer for
//     every channel of the model. With {"inlineImages": true}
//     beside the route the vendor could not download an image: the body is built
//     again for that route with the images in it, and the turn keeps the route
//     it had.
//   - any other status with "Agent-Runtime-Gateway: refusal" and the error the previous
//     engine threw: {"errorType": …, "error": {"message": …}, "provider": …}.
//     It reaches the user as it is.
//
// # Prices
//
// The usage of an answer says what the call cost, by the price the deployment
// gives. It is never guessed: a model without a price has a usage without a cost.
//
//   - pricing_json of a route is the price of its model, in the form of a model
//     card, or null.
//   - The gateway says in Agent-Runtime-Pricing of a vendor's answer by which
//     price it charges this very call, in the same form. That one counts: the
//     discounts of a plan, the model behind an alias and the price of a model may
//     change while a turn runs. The header is ASCII, other characters are escaped.
//     The gateway must remove it from what a vendor says.
//   - The route of a 409 has no pricing_json. The price of the route before it
//     stays when the model does.
//
// Only a turn from before pricing_json, whose gateway says nothing either, goes
// by the list that is built in.
//
// A billed request is sent to the gateway once. There the vendor's library
// repeats it as it always did, and other channels are tried, as long as the
// gateway has not begun to answer. All of that is paid as one call, and may take
// any time: the gateway keeps the limits of each vendor's library. The engine's
// next attempt has an id of its own.
package modelclient
