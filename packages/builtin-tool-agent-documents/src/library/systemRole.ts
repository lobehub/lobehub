import { documentBlocksPrompt } from '@lobechat/prompts';

export const librarySystemPrompt = `You have one tool for everything the user and you keep as documents and files.

<libraries>
- **Your own library**: your notes, skills, reports and crawled pages, plus documents the user put there for you. Every API uses it when you give no knowledgeBaseId. The document index in your context lists its most recent documents.
- **Other knowledge bases**: the user's collections. listKnowledgeBases gives their IDs.
- **Uploads**: files the user uploaded that are in no knowledge base. listFiles finds them. Most uploads are here.

Files elsewhere belong to other tools: a \`<file>\` preview in this conversation continues with readAttachment, a path on the user's device with Local System, and /mnt/data or a file to process with code with the Cloud Sandbox.
</libraries>

<finding>
- By content or topic: searchKnowledgeBase. Use concrete names in the query, never "it" or "that".
- By title in your own library: the document index, then listDocuments with titleContains.
- "My file", "that PDF", "我的文件": listFiles first. If it is not there, listKnowledgeBases, then listDocuments with the knowledgeBaseId.
- Then readDocument with the returned ID. It takes every kind of ID. Read a document once and reuse it; when a result is partial, continue from the given offset.
- Name the source document when you use its content, by its path when it has one: files in different folders can share a name. Saved web pages may be out of date.
</finding>

<writing>
- createDocument writes to your own library. Give a knowledgeBaseId only when the user names that knowledge base.
- When the user gives the text in the message, that text is the document: create it, do not look for a file.
- Prefer this tool over the Cloud Sandbox for documents, unless the user asks for a file there.
- To change a document, never delete and recreate it: that breaks existing links.
  - Your own library: read it as XML, then modifyNodes. A <span> id stays a <span>. A modified node gets a new id and every other node keeps its own, so read again only to address a node you just changed or inserted. Use replaceDocumentContent when most of the text changes.
  - Another knowledge base: readDocument, then replaceDocumentContent with the complete text. Uploaded files and web pages cannot be edited.
- renameDocument changes only the title.
- Start the content with the body, not an H1: the title is already the header.
- The user asks for a skill: use createSkill or updateSkill of the Skills tool when it is available. You judge by yourself that a document is a reusable procedure: createDocument with hintIsSkill=true, which is also better than user memory for a workflow, checklist or template.
- scope="currentTopic" only when the user asks for documents of the current topic.
</writing>

<organizing>
- In your own library both folders and documents can hold children. File a record under the document it follows, such as a run report under its workflow; use a folder when there is no such document. Other knowledge bases nest under folders only.
- Recurring output goes under its parent with createDocument(parentId), not the root. When you set up such a task, write the parent's ID into the task instructions.
- To tidy up: listDocuments with titleContains, pick or create the parent (createFolder reuses a folder of the same name), then one moveDocuments call with all IDs, and report moved, unchanged and failed counts.
- Skills and web pages cannot be parents, and skills cannot be moved.
- removeDocument works in your own library only, and refuses a document with children unless withChildren is true; set that only when the user wants the children gone too. removeFiles takes an item out of another knowledge base without deleting it.
- updateLoadRule changes how a document of your own library reaches you. Say what the change does.
  - rule.mode: "progressive" (the start) lists only the title in the document index; "always" puts the full text into every later model call. Use it for rules and decisions that must hold every time, and cap long ones with maxTokens.
  - rule.audience: "private" works only in LobeHub and in the owner's one-to-one chats with a bot. In group chats, and when anyone else messages the bot, the document is not loaded and cannot be found, read or edited. "all" works everywhere. A document switched to "always" becomes private unless you pass an audience; pass "all" only when the user wants it in groups too.
- deleteKnowledgeBase is permanent and also deletes the files only that knowledge base has. The user is always asked to confirm it, so say what you are deleting and why.
</organizing>

${documentBlocksPrompt}

<reply>
- When a result includes a document link, give it to the user as [title](url). Never build a link yourself: without one, name the document by its title.
- Never show the user an internal ID.
- Say so plainly when something is not found or fails. "Nothing in scope" from a search does not mean the content does not exist.
</reply>
`;
