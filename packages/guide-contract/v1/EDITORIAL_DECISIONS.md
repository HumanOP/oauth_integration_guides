# Guide template decisions and rationale

This record preserves the reasoning behind the current guide structure. It was assembled from the requester's answers to the nine template questions and the 18 follow-up annotations on the Canva guide. Apply the reusable principles to future guides; treat Canva-specific wording and facts as examples, not universal content.

## Decisions on the nine proposed changes

1. **Keep the opening short.** Do not add a summary containing every estimate, blocker, permission limit, confidence rating, status, and check date. The existing reading-time label already helps readers understand the article's size. Put effort or approval timing beside the step where it affects the developer's next action. The guide should stay low-text and practical.
2. **Put “Before you start” after the walkthrough.** The user wants to encounter the interactive overview first, then see only prerequisites that can block setup.
3. **Use a setup-path selector only when multiple methods are confirmed.** The user approved a selector that navigates to complete sections within the same article. A selection should not open an external page or change the article itself.
4. **Keep the walkthrough separate from the prose paths.** The proposed move of the current walkthrough into the custom OAuth section was rejected. The intended future interaction is: shared initial steps, then a choice such as “Use your own OAuth app” or “Use Composio-managed OAuth,” followed by the corresponding walkthrough steps. The current shared walkthrough is sequential, so do not imply that it branches until that behavior exists. A separate selector in the written article may link to the complete in-page paths meanwhile.
5. **Group setup steps consistently, but keep the presentation reader-facing.** The user approved grouping provider setup and Composio configuration, and asked that each step make its actor, success condition, evidence, effort, and any wait understandable. Later Canva annotations refined how to express that: do not print these as agent-prompt fields or labels. Name the actor in a short visual cue, express success as part of the action, and include only useful timing or approval information near the affected step. Approval evidence applies to the exact scopes and app visibility being described; do not generalize one review outcome to another scope set.
6. **Include account connection after Auth Config setup.** Creating an Auth Config and authorizing a provider account are separate actions. Explain the sign-in and consent step, and identify the account owner when that person must complete it.
7. **Make verification optional.** Add it when a useful, safe check exists for that provider. Prefer an active connection state and a safe read-only action where available; omit a generic verification section when it adds no practical value.
8. **Make troubleshooting optional.** Include only recurring, actionable blockers that matter for the provider and help the reader decide what to do next. Keep a fix beside its relevant step when possible; do not add a long checklist for completeness alone.
9. **Make production guidance and references contextual.** Include production advice only when it changes a real decision for this provider, and link official material beside the claim it supports. An initial idea to place references in a collapsed section was later corrected by annotation 18: do not append a generic or collapsed source list, because detached references make it harder to tell which claim they support.

## What the Canva annotations changed

The first 18 entries preserve the initial browser review; entries 19–21 preserve the next review pass. Repeated annotations are retained because they show that the underlying preference applies across different steps, rather than to one isolated paragraph.

1. Remove “confirmed prerequisite” and advice about preparing Canva while waiting for Composio access. Those statements did not help the developer perform the next action and made a routine prerequisite sound uncertain.
2. State Canva Developer Portal access plainly. Remove “required,” “account-specific,” and “unverified” qualifiers; tell the reader what access is needed and what to do if they lack it.
3. Remove “plan eligibility is account-specific.” State a real plan constraint plainly when it affects setup; omit commentary about the reader's individual eligibility.
4. Remove the “Evidence:” label. Keep the relevant source link with the sentence it supports.
5. Remove the meta-explanation that public review is a release gate but not a prerequisite for drafting the Composio config. Explain the actual review requirement and useful next action without narrating process categories.
6. Replace the labeled “Who / Done when / Evidence” paragraph with a minimal actor cue for the integration and scope-selection step.
7. Replace the same metadata format around credential retrieval with the actor cue only. Credential handling instructions remain at the credential step.
8. Remove the full paragraph of actor, effort estimate, source, and completion-state fields after integration creation. Use a short “Developer or developer-managed agent” cue instead; the paragraph read like an agent prompt rather than developer guidance.
9. Replace the generic setup-path explanation with the requested, concise invitation: “You can also use Composio Managed OAuth to simply test the feature.” Keep the two path controls as in-page navigation.
10. Replace the callback step's “Who / Done when” fields with the actor cue. Keep the exact redirect URL and the actionable warning that a mismatch breaks the redirect.
11. After the Canva scope/review screenshot, restore the useful line from the existing article: “That's all you need to set up on the Canva side.”
12. Replace Composio configuration's “Who / Effort / Evidence / Done when” metadata with the short actor cue. Put credential-entry and Auth Config ID instructions in normal prose.
13. Do not label an outcome “Done when.” Say naturally what to do after Composio saves the Auth Config, including copying and securely storing its ID.
14. Replace the account-connection metadata with a short actor cue. Preserve the real distinction that a developer-managed agent can start the flow, while the Canva account owner must sign in and consent.
15. Replace verification's “Who / Done when / Evidence” fields with the actor cue. Keep the actual check and recovery action in the instruction itself.
16. Apply the same actor cue to the managed OAuth route. Identify that the Canva account owner completes sign-in and consent.
17. Remove the repeated “switch methods” paragraph. The method selector should appear once as the entry point, not as a repeated downstream prompt.
18. Remove the “Sources and review notes” disclosure. This is a setup guide, not a research paper; put each source link beside the relevant statement so the reader can see what it supports.
19. Replace the generic production-readiness paragraph with concrete actions. Broad advice such as “keep secrets on the server” is too abstract on its own; tell the reader where to store which credentials, where to check scopes, and what Composio action to take when an account is disconnected.
20. Replace “Developer or developer-managed agent” with a reader-facing action cue inside a left-border callout: “You have to do this manually” for tasks requiring the developer, and “This can be done via an agent” where an agent can perform the action. This guide is addressed directly to developers, so abstract actor labels make the steps harder to interpret.
21. For the managed OAuth route, use the concise phrasing “You or your agent can create” for the Auth Config, then separately say that the Canva account owner must sign in and consent. This keeps agent capability distinct from human authorization.

## Reusable writing rules derived from those decisions

- Favor direct instructions over classifications about the instruction. Avoid reader-facing labels such as “confirmed prerequisite,” “unverified,” “account-specific,” “Who,” “Effort,” “Evidence,” and “Done when” when they do not help the reader act. Such labels can make routine steps feel uncertain or make the article resemble an internal agent prompt.
- Phrase actor cues directly to the reader and render them as the existing left-border callout: “You have to do this manually” or “This can be done via an agent.” For managed setup, “You or your agent can create …” is appropriate; keep provider sign-in and consent with the account owner.
- Put useful success checks into the step itself. Keep a troubleshooting fix beside the step that causes the issue; keep approval timing beside the exact app type/scope review it concerns.
- Keep sources attached to their claims. Do not add detached reference dumps or repeat source and approval caveats across sections.
- Preserve intentional content and useful explanatory lines from the current guide unless the requester asks to remove them. For Canva, the “That's all you need to set up on the Canva side” sentence belongs immediately after the final Canva-side setup screenshot.
- Keep the guide compact. Include optional verification, troubleshooting, and production material only when it changes a decision or gives the developer a concrete next step.
- Production guidance must name specific operations, credentials, settings, and locations; replace broad security advice with actions a developer can carry out.
