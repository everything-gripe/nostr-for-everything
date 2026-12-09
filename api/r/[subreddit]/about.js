import {getGroup} from "../../nostr";

export default async function (request, response) {
    response.send(await getGroup(request.query.subreddit))
}