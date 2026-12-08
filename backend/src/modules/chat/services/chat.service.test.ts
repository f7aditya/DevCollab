import { ChatService } from "./chat.service";
import { ChannelRepository } from "../repositories/channel.repository";
import { MessageRepository } from "../repositories/message.repository";

jest.mock("../repositories/channel.repository", () => ({
  ChannelRepository: { findById: jest.fn() },
}));
jest.mock("../repositories/message.repository", () => ({
  MessageRepository: { create: jest.fn() },
}));

describe("ChatService.sendMessage", () => {
  it("does not persist a message when the channel belongs to another project", async () => {
    (ChannelRepository.findById as jest.Mock).mockResolvedValue({
      projectId: { toString: () => "project-one" },
    });

    await expect(
      ChatService.sendMessage("channel-one", "project-two", "user-one", {
        content: "hello",
      } as any),
    ).rejects.toThrow("Channel does not belong to this project");
    expect(MessageRepository.create).not.toHaveBeenCalled();
  });
});
