def test_health(client):
    assert client.get("/health").get_json() == {"status": "ok"}


def test_create_then_read_a_link(client):
    created = client.post("/links", json={"url": "https://flask.palletsprojects.com", "slug": "flask", "title": "Flask"})
    assert created.status_code == 201
    assert client.get("/links/flask").get_json() == {"slug": "flask", "url": "https://flask.palletsprojects.com", "title": "Flask"}
    assert [link["slug"] for link in client.get("/links").get_json()["links"]] == ["flask"]


def test_a_short_link_redirects_and_counts(client):
    client.post("/links", json={"url": "https://example.com", "slug": "ex"})
    response = client.get("/ex")
    assert response.status_code == 302
    assert response.headers["Location"] == "https://example.com"
    assert client.get("/links/ex/stats").get_json()["clicks"] == 1


def test_errors_answer_with_their_status(client):
    assert client.get("/links/nope").status_code == 404
    assert client.post("/links", json={"url": "not a url"}).status_code == 400
    client.post("/links", json={"url": "https://example.com", "slug": "ex"})
    assert client.post("/links", json={"url": "https://example.org", "slug": "ex"}).status_code == 409


def test_delete_a_link(client):
    client.post("/links", json={"url": "https://example.com", "slug": "ex"})
    assert client.delete("/links/ex").status_code == 204
    assert client.get("/ex").status_code == 404
